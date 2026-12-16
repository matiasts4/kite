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
use super::triggers::*;

pub(super) fn agent_allows_scheduling(agent_id: &str) -> bool {
    let roster = agents().lock().unwrap();
    let Some(agent) = roster.iter().find(|agent| agent.id == agent_id) else {
        return false;
    };
    agent.allow_agent_scheduling != Some(false)
}

pub(super) fn is_routine_currently_running(record: &Value) -> bool {
    let Some(routine_id) = record.get("id").and_then(Value::as_str) else {
        return false;
    };
    if in_flight_routines()
        .lock()
        .map(|set| set.contains(routine_id))
        .unwrap_or(false)
    {
        return true;
    }
    if let Some(thread_id) = record.get("lastRunThreadId").and_then(Value::as_str) {
        if crate::chat::is_turn_running(thread_id) {
            return true;
        }
    }
    false
}

pub(super) struct DueSelectionOutcome {
    pub(super) due: Vec<(String, String)>,
    pub(super) expired: Vec<(String, String)>,
    pub(super) missed_skipped: Vec<(String, String)>,
    pub(super) mutated: bool,
}

pub(super) fn select_and_advance_due_routines_detailed<F, G>(
    list: &mut [Value],
    now: i64,
    allows_scheduling: F,
    is_running: G,
) -> DueSelectionOutcome
where
    F: Fn(&str) -> bool,
    G: Fn(&Value) -> bool,
{
    let mut out = DueSelectionOutcome {
        due: Vec::new(),
        expired: Vec::new(),
        missed_skipped: Vec::new(),
        mutated: false,
    };
    for record in list.iter_mut() {
        if record.get("enabled").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        if is_routine_expired(record, now) {
            record["enabled"] = json!(false);
            out.mutated = true;
            if let (Some(agent_id), Some(routine_id)) = (
                record.get("agentId").and_then(Value::as_str).map(str::to_string),
                record.get("id").and_then(Value::as_str).map(str::to_string),
            ) {
                out.expired.push((agent_id, routine_id));
            }
            continue;
        }
        if is_session_open_routine(record)
            || record
                .get("cadence")
                .and_then(|c| c.get("kind"))
                .and_then(Value::as_str)
                == Some("event")
        {
            continue;
        }
        let mut released_hold_at: Option<i64> = None;
        if let Some(hold_until) = record.get("quotaHoldUntilMs").and_then(Value::as_i64) {
            if now < hold_until {
                continue;
            }
            released_hold_at = Some(hold_until);
            record["quotaHoldUntilMs"] = Value::Null;
            out.mutated = true;
        }
        let Some(next_at) = record.get("nextRunAtUnixMs").and_then(Value::as_i64) else {
            continue;
        };
        if next_at > now {
            continue;
        }
        let Some(agent_id) = record.get("agentId").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let Some(routine_id) = record.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        if !allows_scheduling(&agent_id) || is_running(record) {
            continue;
        }
        // Advance strictly into the future so overdue routines never fire catch-up bursts.
        let mut next = next_run_after(&record["cadence"], now);
        if next <= now {
            next = now.saturating_add(MS_PER_MINUTE);
        }
        record["nextRunAtUnixMs"] = json!(next);
        out.mutated = true;

        let effective_due_at = match released_hold_at {
            Some(hold) => next_at.max(hold),
            None => next_at,
        };
        let lag_ms = now.saturating_sub(effective_due_at);
        let policy = effective_missed_run_policy(record);
        let grace_ms = (effective_missed_run_grace_secs(record) as i64).saturating_mul(1000);
        let should_run = if policy == "catch_up_once" {
            lag_ms <= grace_ms
        } else {
            lag_ms <= MISSED_RUN_ON_TIME_TOLERANCE_MS
        };
        if should_run {
            out.due.push((agent_id, routine_id));
        } else {
            out.missed_skipped.push((agent_id, routine_id));
        }
    }
    out
}

pub(super) fn select_and_advance_due_routines_with_expired<F, G>(
    list: &mut [Value],
    now: i64,
    allows_scheduling: F,
    is_running: G,
) -> (Vec<(String, String)>, Vec<(String, String)>)
where
    F: Fn(&str) -> bool,
    G: Fn(&Value) -> bool,
{
    let out = select_and_advance_due_routines_detailed(list, now, allows_scheduling, is_running);
    (out.due, out.expired)
}

#[allow(dead_code)]
pub(super) fn select_and_advance_due_routines<F, G>(
    list: &mut [Value],
    now: i64,
    allows_scheduling: F,
    is_running: G,
) -> Vec<(String, String)>
where
    F: Fn(&str) -> bool,
    G: Fn(&Value) -> bool,
{
    select_and_advance_due_routines_with_expired(list, now, allows_scheduling, is_running).0
}

pub(super) fn tick_due_routines_at_with_estop(now: i64, estop_active: bool) -> usize {
    if estop_active || crate::remote::is_automations_disabled() {
        return 0;
    }
    let (due, expired, missed_skipped, mutated): (
        Vec<(String, String, Value)>,
        Vec<(String, String)>,
        Vec<(String, String)>,
        bool,
    ) = {
        let mut list = routines().lock().unwrap();
        let selection = select_and_advance_due_routines_detailed(
            &mut list,
            now,
            agent_allows_scheduling,
            is_routine_currently_running,
        );
        if selection.due.is_empty() {
            (
                Vec::new(),
                selection.expired,
                selection.missed_skipped,
                selection.mutated,
            )
        } else {
            let mut pairs = Vec::with_capacity(selection.due.len());
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                for (agent_id, routine_id) in selection.due {
                    if !in_flight.insert(routine_id.clone()) {
                        continue;
                    }
                    if let Some(record) = list
                        .iter()
                        .find(|record| is_routine(record, &agent_id, &routine_id))
                        .cloned()
                    {
                        pairs.push((agent_id, routine_id, record));
                    } else {
                        in_flight.remove(&routine_id);
                    }
                }
            }
            (
                pairs,
                selection.expired,
                selection.missed_skipped,
                selection.mutated,
            )
        }
    };

    for (agent_id, routine_id) in &expired {
        let _ = record_routine_run(&RoutineRunRecord {
            run_id: Uuid::new_v4().to_string(),
            routine_id: routine_id.clone(),
            agent_id: agent_id.clone(),
            trigger_kind: "schedule".to_string(),
            status: "skipped".to_string(),
            started_at_unix_ms: now,
            finished_at_unix_ms: Some(now),
            thread_id: None,
            summary: Some("Routine deadline expired".to_string()),
            changed_files_count: 0,
            retry_attempt: 0,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        });
    }

    for (agent_id, routine_id) in &missed_skipped {
        let _ = record_routine_run(&RoutineRunRecord {
            run_id: Uuid::new_v4().to_string(),
            routine_id: routine_id.clone(),
            agent_id: agent_id.clone(),
            trigger_kind: "schedule".to_string(),
            status: "skipped".to_string(),
            started_at_unix_ms: now,
            finished_at_unix_ms: Some(now),
            thread_id: None,
            summary: Some("Missed routine run skipped per policy/grace window".to_string()),
            changed_files_count: 0,
            retry_attempt: 0,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        });
    }

    if mutated || !expired.is_empty() || !due.is_empty() {
        persist();
    }

    if due.is_empty() {
        return 0;
    }

    let mut triggered = 0usize;
    for (agent_id, routine_id, record) in due {
        let outcome = execute_routine_record(&agent_id, &routine_id, &record);
        match outcome {
            Ok(_) => {
                // Background settlement waiter owns releasing `in_flight_routines` once settled.
                triggered += 1;
            }
            Err(err) => {
                if let Ok(mut in_flight) = in_flight_routines().lock() {
                    in_flight.remove(&routine_id);
                }
                let _ = apply_routine_quota_hold_at(
                    &agent_id,
                    &routine_id,
                    &err.message,
                    now,
                    QUOTA_HOLD_DEFAULT_MS,
                );
                {
                    let mut list = routines().lock().unwrap();
                    if let Some(item) = list
                        .iter_mut()
                        .find(|item| is_routine(item, &agent_id, &routine_id))
                    {
                        item["lastError"] = json!(err.message);
                    }
                }
                persist();
            }
        }
    }
    triggered
}

pub fn tick_due_routines_at(now: i64) -> usize {
    if crate::remote::is_automations_disabled() {
        return 0;
    }
    let triggered = tick_due_routines_at_with_estop(now, crate::estop::is_estop_active());
    let _ = crate::background_tasks::evaluate_due_reminders(Some(now));
    triggered
}

