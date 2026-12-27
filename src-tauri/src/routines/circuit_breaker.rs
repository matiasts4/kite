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
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RoutineCircuitBreakerResult {
    pub consecutive_failures: u64,
    pub tripped: bool,
}

pub(crate) fn apply_routine_circuit_breaker_with_error_in_record(
    record: &mut Value,
    succeeded: bool,
    error_text: Option<&str>,
    threshold: u64,
) -> RoutineCircuitBreakerResult {
    let mut state = crate::autonomy_guard::CircuitBreakerState {
        consecutive_failures: record
            .get("consecutiveFailures")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        last_error_fingerprint: record
            .get("lastErrorFingerprint")
            .and_then(Value::as_str)
            .map(str::to_string),
        last_error_preview: record
            .get("lastError")
            .and_then(Value::as_str)
            .map(str::to_string),
        tripped: record.get("pausedReason").and_then(Value::as_str) == Some("circuit_breaker"),
        tripped_at_unix_ms: None,
    };
    let mut policy = record
        .get("budgetPolicy")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::HardBudgetPolicy>(v.clone()).ok())
        .unwrap_or_default();
    policy.circuit_breaker_threshold = threshold as u32;

    let decision = crate::autonomy_guard::evaluate_circuit_breaker(
        &mut state,
        &policy,
        succeeded,
        error_text,
    );
    record["consecutiveFailures"] = json!(state.consecutive_failures);
    record["lastErrorFingerprint"] = match state.last_error_fingerprint {
        Some(fp) => json!(fp),
        None => Value::Null,
    };
    match decision {
        crate::autonomy_guard::CircuitBreakerDecision::Healthy {
            consecutive_failures,
        } => {
            if succeeded
                && record.get("pausedReason").and_then(Value::as_str) == Some("circuit_breaker")
            {
                record["pausedReason"] = Value::Null;
            }
            RoutineCircuitBreakerResult {
                consecutive_failures: u64::from(consecutive_failures),
                tripped: false,
            }
        }
        crate::autonomy_guard::CircuitBreakerDecision::Tripped {
            consecutive_failures,
            ..
        } => {
            record["enabled"] = json!(false);
            record["nextRunAtUnixMs"] = Value::Null;
            record["pausedReason"] = json!("circuit_breaker");
            RoutineCircuitBreakerResult {
                consecutive_failures: u64::from(consecutive_failures),
                tripped: true,
            }
        }
    }
}

pub(crate) fn apply_routine_circuit_breaker_in_record(
    record: &mut Value,
    succeeded: bool,
    threshold: u64,
) -> RoutineCircuitBreakerResult {
    apply_routine_circuit_breaker_with_error_in_record(record, succeeded, None, threshold)
}

/// Evaluates hard daily budgets (tokens, wall time, runs/day) on a routine record using the
/// shared `autonomy_guard` engine. Pauses the routine when a hard cap is exceeded.
pub(crate) fn evaluate_routine_hard_budget_in_record(
    record: &mut Value,
    now_ms: i64,
    estimated_next_tokens: u64,
) -> crate::autonomy_guard::BudgetCheckResult {
    let policy = record
        .get("budgetPolicy")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::HardBudgetPolicy>(v.clone()).ok())
        .unwrap_or_default();
    let usage = record
        .get("budgetUsage")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::BudgetUsageSnapshot>(v.clone()).ok())
        .unwrap_or_default();
    let res = crate::autonomy_guard::evaluate_hard_budget(
        &policy,
        &usage,
        now_ms,
        estimated_next_tokens,
    );
    if matches!(res, crate::autonomy_guard::BudgetCheckResult::PauseBudget { .. }) {
        record["enabled"] = json!(false);
        record["nextRunAtUnixMs"] = Value::Null;
        record["pausedReason"] = json!("budget_exceeded");
    }
    res
}

/// Records consumed tokens & wall time on a routine's daily budget usage snapshot.
pub(crate) fn record_routine_budget_usage_in_record(
    record: &mut Value,
    now_ms: i64,
    tokens: u64,
    wall_secs: u64,
) {
    let mut usage = record
        .get("budgetUsage")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::BudgetUsageSnapshot>(v.clone()).ok())
        .unwrap_or_default();
    usage.record_run(now_ms, tokens, wall_secs);
    record["budgetUsage"] = json!(usage);
}

/// Records an integration / discard / revert outcome on a routine's earned Trust Ladder.
pub(crate) fn record_routine_trust_outcome_in_record(
    record: &mut Value,
    outcome: crate::autonomy_guard::TrustOutcome,
) -> crate::autonomy_guard::TrustTransition {
    let mut state = record
        .get("trustLadder")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::TrustLadderState>(v.clone()).ok())
        .unwrap_or_default();
    let tr = crate::autonomy_guard::record_trust_outcome(
        &mut state,
        outcome,
        crate::autonomy_guard::TRUST_PROMOTION_THRESHOLD,
    );
    record["trustLevel"] = json!(state.level.as_str());
    record["trustLadder"] = json!(state);
    tr
}

pub(crate) fn record_routine_circuit_breaker_needs_you_at(
    mind_root: &Path,
    agent_id: &str,
    routine_id: &str,
    routine_name: &str,
    consecutive_failures: u64,
    last_error: &str,
) -> Option<String> {
    let err_preview: String = last_error.trim().chars().take(400).collect();
    let payload = json!({
        "agentId": agent_id,
        "title": format!("Routine '{routine_name}' paused after {consecutive_failures} consecutive failures"),
        "description": format!(
            "Circuit breaker paused routine '{routine_name}' ({routine_id}) after {consecutive_failures} consecutive failures.\n\nLast error: {err_preview}"
        ),
        "status": "needs_you",
        "kind": "decision",
        "source": "routine_circuit_breaker",
        "linkedRoutineId": routine_id,
        "question": format!("Routine '{routine_name}' failed {consecutive_failures} times in a row and was paused. How would you like to proceed?"),
        "options": [
            { "id": "resume", "label": "Inspect & Re-enable", "description": "Review the error and re-enable the routine." },
            { "id": "keep_paused", "label": "Keep Paused", "description": "Leave the routine paused until fixed." }
        ]
    });
    crate::agent_items::create_agent_work_item_at(mind_root, &payload)
        .ok()
        .and_then(|v| v.pointer("/item/id").and_then(Value::as_str).map(str::to_string))
}

pub(super) fn update_routine_run_metadata(
    agent_id: &str,
    routine_id: &str,
    last_run_status: &str,
    pending_approval_item_id: Option<&str>,
    last_error: Option<&str>,
) {
    let mut tripped_info: Option<(String, u64)> = None;
    let updated = {
        let mut list = routines().lock().unwrap();
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["lastRunStatus"] = json!(last_run_status);
            item["pendingApprovalItemId"] = match pending_approval_item_id {
                Some(id) if !id.trim().is_empty() => json!(id),
                _ => Value::Null,
            };
            item["lastError"] = match last_error {
                Some(err) if !err.trim().is_empty() => json!(err),
                _ => Value::Null,
            };
            if matches!(last_run_status, "succeeded" | "quiet") {
                apply_routine_circuit_breaker_in_record(
                    item,
                    true,
                    ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
                );
            } else if last_run_status == "failed" {
                let cb = apply_routine_circuit_breaker_with_error_in_record(
                    item,
                    false,
                    last_error,
                    ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
                );
                if cb.tripped {
                    let rname = item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Routine")
                        .to_string();
                    tripped_info = Some((rname, cb.consecutive_failures));
                }
            }
            true
        } else {
            false
        }
    };
    if updated {
        persist();
    }
    if let Some((rname, failures)) = tripped_info {
        let _ = record_routine_circuit_breaker_needs_you_at(
            &crate::agent_mind::agents_root(),
            agent_id,
            routine_id,
            &rname,
            failures,
            last_error.unwrap_or("Routine run failed"),
        );
    }
}

pub(super) fn find_active_approval_item_id_for_routine(
    agent_id: &str,
    routine_id: &str,
    thread_id: &str,
) -> Option<String> {
    let listed = crate::agent_items::list_agent_work_items_sync(Some(json!({
        "agentId": agent_id,
        "status": "needs_you",
    })))
    .ok()?;
    let items = listed.get("items").and_then(Value::as_array)?;
    for item in items {
        let matches_routine =
            item.get("linkedRoutineId").and_then(Value::as_str) == Some(routine_id);
        let matches_thread =
            item.get("linkedThreadId").and_then(Value::as_str) == Some(thread_id);
        if matches_routine || matches_thread {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                return Some(id.to_string());
            }
        }
    }
    None
}

