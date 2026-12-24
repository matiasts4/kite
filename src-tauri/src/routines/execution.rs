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
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;
use super::once_wait::*;

pub(super) fn pause_routine_for_budget_or_breaker(
    agent_id: &str,
    routine_id: &str,
    reason_text: &str,
    is_breaker: bool,
) {
    let paused_reason = if is_breaker {
        "circuit_breaker"
    } else {
        "budget_exceeded"
    };
    let updated = {
        let mut list = routines().lock().unwrap();
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["enabled"] = json!(false);
            item["nextRunAtUnixMs"] = Value::Null;
            item["pausedReason"] = json!(paused_reason);
            item["lastRunStatus"] = json!("paused");
            item["lastError"] = json!(reason_text);
            true
        } else {
            false
        }
    };
    if updated {
        persist();
    }
}

pub(super) fn resolve_budget_trip_reason(
    outcome: &crate::remote::budgets::BudgetCheckOutcome,
    policy: &crate::remote::budgets::UnattendedBudgetPolicy,
) -> crate::remote::budgets::BudgetTripReason {
    outcome.reason.clone().unwrap_or_else(|| {
        crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped {
            consecutive_failures: outcome.state.consecutive_failures.max(1),
            threshold: policy.circuit_breaker_threshold.max(1),
            signature: outcome
                .state
                .pause_reason
                .clone()
                .unwrap_or_else(|| "budget_or_breaker_paused".to_string()),
        }
    })
}

pub(super) fn budget_trip_error_code(reason: &crate::remote::budgets::BudgetTripReason) -> &'static str {
    if matches!(
        reason,
        crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
    ) {
        "routine_circuit_breaker_tripped"
    } else {
        "routine_budget_exceeded"
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn try_budget_gate_and_remote_dispatch_with<F, R, N>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    retry_attempt: i64,
    budget_store: &crate::remote::budgets::BudgetGuardStore,
    rpc_caller: F,
    mut record_run: R,
    mut emit_needs_you: N,
) -> Option<RoutineResult<(String, String)>>
where
    F: FnOnce(&str, &str, Value) -> Result<Value, String>,
    R: FnMut(&RoutineRunRecord),
    N: FnMut(&str, &str, Option<&str>, &crate::remote::budgets::BudgetTripReason) -> Option<String>,
{
    let node_id = effective_routine_node_id(routine);
    let budget_policy = effective_unattended_budget_policy(routine, node_id.as_deref());
    let scope_key = format!("routine:{routine_id}");

    if let Some(ref policy) = budget_policy {
        let outcome = budget_store.check_before_run(&scope_key, node_id.as_deref(), policy);
        if !outcome.allowed {
            let reason = resolve_budget_trip_reason(&outcome, policy);
            let reason_text = reason.to_string();
            let is_breaker = matches!(
                reason,
                crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
            );
            pause_routine_for_budget_or_breaker(agent_id, routine_id, &reason_text, is_breaker);
            let _ = emit_needs_you(agent_id, &scope_key, node_id.as_deref(), &reason);
            let now = now_ms();
            record_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "paused".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(now),
                thread_id: None,
                summary: Some(reason_text.clone()),
                changed_files_count: 0,
                retry_attempt,
                error: Some(reason_text.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: node_id.clone(),
            });
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                in_flight.remove(routine_id);
            }
            return Some(Err(RoutineCommandError::new(
                budget_trip_error_code(&reason),
                &reason_text,
            )));
        }
    }

    let nid = node_id?;
    let policy = budget_policy.unwrap_or_default();
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine")
        .to_string();
    let launch_now = now_ms();
    let started_timer = Instant::now();

    let res = match dispatch_routine_to_remote_node_with(&nid, routine_id, routine, rpc_caller) {
        Ok(remote_val) => {
            let remote_thread_id = remote_val
                .get("threadId")
                .or_else(|| remote_val.get("thread_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let remote_run_id = remote_val
                .get("runId")
                .or_else(|| remote_val.get("run_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let remote_error = remote_val
                .get("error")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let remote_status = remote_val
                .get("status")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    if remote_error.is_some() {
                        "failed".to_string()
                    } else if remote_val.get("skipped").and_then(Value::as_bool) == Some(true)
                        || remote_val.get("started").and_then(Value::as_bool) == Some(false)
                    {
                        "skipped".to_string()
                    } else {
                        "running".to_string()
                    }
                });
            let tokens_used = remote_val
                .get("tokensUsed")
                .or_else(|| remote_val.get("tokens"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let wall_secs = remote_val
                .get("wallTimeSecs")
                .or_else(|| remote_val.get("wallSecs"))
                .and_then(Value::as_u64)
                .unwrap_or_else(|| started_timer.elapsed().as_secs());
            let summary = remote_val
                .get("summary")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    format!(
                        "Routine '{name}' dispatched to remote node '{nid}' ({remote_status})."
                    )
                });
            let finished_at = if matches!(remote_status.as_str(), "running" | "waiting_approval") {
                None
            } else {
                Some(now_ms())
            };

            let post = budget_store.record_run_outcome(
                &scope_key,
                Some(&nid),
                tokens_used,
                wall_secs,
                remote_error.as_deref(),
                &policy,
            );
            record_run(&RoutineRunRecord {
                run_id: remote_run_id.clone(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: remote_status.clone(),
                started_at_unix_ms: launch_now,
                finished_at_unix_ms: finished_at,
                thread_id: remote_thread_id.clone(),
                summary: Some(summary),
                changed_files_count: 0,
                retry_attempt,
                error: remote_error.clone(),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: Some(nid.clone()),
            });

            {
                let mut list = routines().lock().unwrap();
                if let Some(record) = list
                    .iter_mut()
                    .find(|record| is_routine(record, agent_id, routine_id))
                {
                    record["lastRunAtUnixMs"] = json!(launch_now);
                    record["lastRunThreadId"] = json!(remote_thread_id);
                    record["lastRunStatus"] = json!(remote_status);
                    record["lastError"] = json!(remote_error);
                    if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                        let next = next_run_after(&record["cadence"], launch_now);
                        record["nextRunAtUnixMs"] = json!(next);
                    }
                }
            }
            persist();

            if !post.allowed {
                let reason = resolve_budget_trip_reason(&post, &policy);
                let reason_text = reason.to_string();
                let is_breaker = matches!(
                    reason,
                    crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
                );
                pause_routine_for_budget_or_breaker(agent_id, routine_id, &reason_text, is_breaker);
                let _ = emit_needs_you(agent_id, &scope_key, Some(&nid), &reason);
            }

            Ok((remote_thread_id.unwrap_or_default(), remote_run_id))
        }
        Err(err_msg) => {
            let wall_secs = started_timer.elapsed().as_secs();
            let post = budget_store.record_run_outcome(
                &scope_key,
                Some(&nid),
                0,
                wall_secs,
                Some(&err_msg),
                &policy,
            );
            let finish_now = now_ms();
            record_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "failed".to_string(),
                started_at_unix_ms: launch_now,
                finished_at_unix_ms: Some(finish_now),
                thread_id: None,
                summary: Some(format!(
                    "Routine '{name}' failed remote dispatch to '{nid}': {err_msg}"
                )),
                changed_files_count: 0,
                retry_attempt,
                error: Some(err_msg.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: Some(nid.clone()),
            });
            {
                let mut list = routines().lock().unwrap();
                if let Some(record) = list
                    .iter_mut()
                    .find(|record| is_routine(record, agent_id, routine_id))
                {
                    record["lastRunAtUnixMs"] = json!(launch_now);
                    record["lastRunStatus"] = json!("failed");
                    record["lastError"] = json!(err_msg);
                }
            }
            persist();
            if !post.allowed {
                let reason = resolve_budget_trip_reason(&post, &policy);
                let reason_text = reason.to_string();
                let is_breaker = matches!(
                    reason,
                    crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
                );
                pause_routine_for_budget_or_breaker(agent_id, routine_id, &reason_text, is_breaker);
                let _ = emit_needs_you(agent_id, &scope_key, Some(&nid), &reason);
                Err(RoutineCommandError::new(
                    budget_trip_error_code(&reason),
                    &reason_text,
                ))
            } else {
                Err(RoutineCommandError::new(
                    "routine_remote_dispatch_failed",
                    &err_msg,
                ))
            }
        }
    };

    if let Ok(mut in_flight) = in_flight_routines().lock() {
        in_flight.remove(routine_id);
    }
    Some(res)
}

pub(super) fn execute_routine_record(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
) -> RoutineResult<(String, String)> {
    execute_routine_record_with_meta(agent_id, routine_id, routine, "schedule", 0)
}

pub(super) fn execute_routine_record_with_meta(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    retry_attempt: i64,
) -> RoutineResult<(String, String)> {
    ensure_not_estopped_with(crate::estop::is_estop_active())?;
    check_routine_automations_enabled()?;
    check_routine_node_automations_allowed(effective_routine_node_id(routine).as_deref())?;
    let mode = effective_routine_mode(routine);
    let base_prompt = routine
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if mode != "script_only" && base_prompt.is_empty() {
        return Err(invalid("Routine prompt is required."));
    }
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine")
        .to_string();
    let workspace = routine
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let permission_mode = effective_permission_mode(routine);
    let now = now_ms();

    if let Some(expiry_reason) = evaluate_once_wait_expiry(routine, now) {
        let run_id = Uuid::new_v4().to_string();
        let linked_item = {
            let mut list = routines().lock().unwrap();
            if let Some(record) = list
                .iter_mut()
                .find(|record| is_routine(record, agent_id, routine_id))
            {
                record["lastError"] = Value::Null;
                complete_once_wait_in_record(record, expiry_reason)
            } else {
                None
            }
        };
        persist();
        if let Some((aid, item_id)) = linked_item {
            notify_wait_ended_for_item(&aid, &item_id, expiry_reason, now);
        }
        let _ = record_routine_run(&RoutineRunRecord {
            run_id: run_id.clone(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "skipped".to_string(),
            started_at_unix_ms: now,
            finished_at_unix_ms: Some(now),
            thread_id: None,
            summary: Some(format!("Routine expired ({expiry_reason})")),
            changed_files_count: 0,
            retry_attempt,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        if let Ok(mut in_flight) = in_flight_routines().lock() {
            in_flight.remove(routine_id);
        }
        return Ok((String::new(), run_id));
    }

    if let Some(remote_or_paused) = try_budget_gate_and_remote_dispatch_with(
        agent_id,
        routine_id,
        routine,
        trigger_kind,
        retry_attempt,
        crate::remote::budgets::shared_budget_store(),
        call_remote_node_rpc,
        |rec| {
            let _ = record_routine_run(rec);
        },
        |aid, scope_label, nid, reason| {
            crate::remote::budgets::emit_budget_or_breaker_needs_you(aid, scope_label, nid, reason)
        },
    ) {
        return remote_or_paused;
    }

    let script_escalation_context = if mode == "script_only" {
        let script_cmd = validate_script_command(routine.get("scriptCommand"))?
            .ok_or_else(|| invalid("script_only routine requires scriptCommand."))?;
        let escalate_on_exit = validate_escalate_on_exit_code(routine.get("escalateOnExitCode"))?;
        let escalate_pattern = validate_escalate_pattern(routine.get("escalatePattern"))?;
        let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace.as_deref());
        let (exit_code, stdout, stderr) = run_script_only_command(
            &script_cmd,
            cwd.as_deref(),
            Duration::from_secs(SCRIPT_ONLY_TIMEOUT_SECS),
        )
        .map_err(|msg| RoutineCommandError::new("routine_script_failed", &msg))?;
        match should_escalate_script_result(
            exit_code,
            &stdout,
            &stderr,
            escalate_on_exit,
            escalate_pattern.as_deref(),
        ) {
            None => {
                let run_id = Uuid::new_v4().to_string();
                let finish_now = now_ms();
                let stdout_preview = stdout.trim();
                let summary_msg = if stdout_preview.is_empty() {
                    format!("Script completed with exit code {exit_code} (0 tokens used).")
                } else {
                    let clipped: String = stdout_preview.chars().take(600).collect();
                    format!(
                        "Script completed with exit code {exit_code} (0 tokens used): {clipped}"
                    )
                };
                let _ = record_routine_run(&RoutineRunRecord {
                    run_id: run_id.clone(),
                    routine_id: routine_id.to_string(),
                    agent_id: agent_id.to_string(),
                    trigger_kind: trigger_kind.to_string(),
                    status: "succeeded".to_string(),
                    started_at_unix_ms: now,
                    finished_at_unix_ms: Some(finish_now),
                    thread_id: None,
                    summary: Some(summary_msg.clone()),
                    changed_files_count: 0,
                    retry_attempt,
                    error: None,
                    worktree_branch: None,
                    worktree_path: None,
                    commit_sha: None,
                    approval_item_id: None,
                    node_id: None,
                });
                let once_wait_item = {
                    let mut list = routines().lock().unwrap();
                    if let Some(record) = list
                        .iter_mut()
                        .find(|record| is_routine(record, agent_id, routine_id))
                    {
                        record["lastRunAtUnixMs"] = json!(now);
                        record["lastRunStatus"] = json!("succeeded");
                        record["lastError"] = Value::Null;
                        record["quotaHoldUntilMs"] = Value::Null;
                        if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                            let next = next_run_after(&record["cadence"], now);
                            record["nextRunAtUnixMs"] = json!(next);
                        }
                    }
                    let _ = apply_oneshot_disable_in_list(&mut list, agent_id, routine_id);
                    complete_once_wait_in_list(&mut list, agent_id, routine_id, "event").1
                };
                persist();
                if let Some(item_id) = once_wait_item {
                    notify_wait_ended_for_item(agent_id, &item_id, "event", finish_now);
                }
                if let Ok(mut in_flight) = in_flight_routines().lock() {
                    in_flight.remove(routine_id);
                }
                let has_actions = routine
                    .get("outputActions")
                    .and_then(Value::as_array)
                    .is_some_and(|a| !a.is_empty());
                if has_actions {
                    dispatch_output_actions(
                        agent_id,
                        routine_id,
                        routine,
                        None,
                        &summary_msg,
                        false,
                        0,
                    );
                }
                return Ok((String::new(), run_id));
            }
            Some(reason) => {
                let out_clip: String = stdout.trim().chars().take(1500).collect();
                let err_clip: String = stderr.trim().chars().take(1500).collect();
                Some(format!(
                    "[script_only escalation: {reason}]\nCommand: `{script_cmd}`\nExit code: {exit_code}\nStdout:\n{out_clip}\nStderr:\n{err_clip}"
                ))
            }
        }
    } else {
        None
    };

    let pending_precheck_fp = match evaluate_routine_precheck(routine, agent_id, workspace.as_deref())? {
        Ok(maybe_fp) => maybe_fp,
        Err((_code, summary_msg)) => {
            let run_id = Uuid::new_v4().to_string();
            let finish_now = now_ms();
            let _ = record_routine_run(&RoutineRunRecord {
                run_id: run_id.clone(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "skipped".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(finish_now),
                thread_id: None,
                summary: Some(summary_msg),
                changed_files_count: 0,
                retry_attempt,
                error: None,
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            {
                let mut list = routines().lock().unwrap();
                if let Some(record) = list
                    .iter_mut()
                    .find(|record| is_routine(record, agent_id, routine_id))
                {
                    record["lastRunAtUnixMs"] = json!(now);
                    record["lastError"] = Value::Null;
                    if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                        let next = next_run_after(&record["cadence"], now);
                        record["nextRunAtUnixMs"] = json!(next);
                    }
                }
            }
            persist();
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                in_flight.remove(routine_id);
            }
            return Ok((String::new(), run_id));
        }
    };

    let compiled_base = compile_routine_prompt(agent_id, routine);
    let prompt = match script_escalation_context {
        Some(esc) if compiled_base.trim().is_empty() => esc,
        Some(esc) => format!("{esc}\n\n{compiled_base}"),
        None => compiled_base,
    };
    let agent_profile = {
        let roster = agents().lock().unwrap();
        roster.iter().find(|agent| agent.id == agent_id).cloned()
    }
    .ok_or_else(agent_not_found)?;
    let provider = match chat_provider_for_engine(&agent_profile.engine) {
        Some(p) => p,
        None => {
            let err = RoutineCommandError::new(
                "routine_runtime_unavailable",
                "Routine runs are unavailable in this Kite Code build.",
            );
            let _ = record_routine_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "failed".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(now),
                thread_id: None,
                summary: Some(format!("Routine '{name}' skipped: provider runtime unavailable.")),
                changed_files_count: 0,
                retry_attempt,
                error: Some(err.message.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            return Err(err);
        }
    };

    let worktree_ctx = if effective_routine_mode(routine) == "safe_background"
        && effective_isolation_mode(routine) == "worktree"
    {
        let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace.as_deref());
        let Some(repo_root) = cwd
            .as_deref()
            .and_then(crate::chat::subagents::resolve_canonical_git_repo_root)
        else {
            let err = RoutineCommandError::new(
                "routine_worktree_failed",
                "Safe background routine requires a valid Git workspace for worktree isolation.",
            );
            update_routine_run_metadata(agent_id, routine_id, "failed", None, Some(&err.message));
            return Err(err);
        };
        let base_sha = match read_git_head_sha(&repo_root) {
            Ok(sha) => sha,
            Err(msg) => {
                let err = RoutineCommandError::new("routine_worktree_failed", &msg);
                update_routine_run_metadata(
                    agent_id,
                    routine_id,
                    "failed",
                    None,
                    Some(&err.message),
                );
                return Err(err);
            }
        };
        let slug = format!(
            "{}-{}",
            sanitize_routine_worktree_slug(&name),
            &Uuid::new_v4().simple().to_string()[..8]
        );
        let branch_name = format!("auto/routine-{slug}");
        let provisioned = match crate::workspace_backend::active_backend().provision(
            &repo_root,
            crate::workspace_backend::ProvisionScope::Routine {
                branch_name: branch_name.clone(),
                dir_slug: slug.clone(),
            },
        ) {
            Ok(p) => p,
            Err(msg) => {
                let err = RoutineCommandError::new("routine_worktree_failed", &msg);
                update_routine_run_metadata(
                    agent_id,
                    routine_id,
                    "failed",
                    None,
                    Some(&err.message),
                );
                return Err(err);
            }
        };
        Some(WorktreeRunContext {
            repo_root,
            worktree_path: provisioned.worktree_path,
            worktree_branch: branch_name,
            base_sha,
            workspace_backend: provisioned.backend,
            workspace_tx_id: provisioned.tx_id,
            workspace_env: provisioned.env,
        })
    } else {
        None
    };

    let pre_run_base_sha = if let Some(wt) = worktree_ctx.as_ref() {
        Some(wt.base_sha.clone())
    } else if effective_routine_mode(routine) == "safe_background"
        && effective_commit_policy(routine) == "local_only_guarded"
    {
        resolve_routine_cwd_for_agent(Some(agent_id), workspace.as_deref())
            .as_deref()
            .and_then(crate::chat::subagents::resolve_canonical_git_repo_root)
            .and_then(|repo_root| read_git_head_sha(&repo_root).ok())
    } else {
        None
    };

    let mut local_guard_pause: Option<(bool, String)> = None;
    {
        let mut list = routines().lock().unwrap();
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            if item.get("pausedReason").and_then(Value::as_str) == Some("circuit_breaker") {
                let err_preview = item
                    .get("lastError")
                    .and_then(Value::as_str)
                    .unwrap_or("Circuit breaker is tripped.")
                    .to_string();
                local_guard_pause = Some((true, err_preview));
            } else if item.get("budgetPolicy").is_some_and(Value::is_object)
                || item.get("budgetUsage").is_some_and(Value::is_object)
            {
                if let crate::autonomy_guard::BudgetCheckResult::PauseBudget { reason, .. } =
                    evaluate_routine_hard_budget_in_record(item, now, 0)
                {
                    item["lastRunStatus"] = json!("paused");
                    item["lastError"] = json!(reason);
                    local_guard_pause = Some((false, reason));
                }
            }
        }
    }
    if let Some((is_breaker, reason)) = local_guard_pause {
        persist();
        let err_code = if is_breaker {
            "routine_circuit_breaker_tripped"
        } else {
            "routine_budget_exceeded"
        };
        if !is_breaker {
            let _ = crate::autonomy_guard::record_budget_pause_needs_you_at(
                &crate::agent_mind::agents_root(),
                agent_id,
                "routine",
                routine_id,
                &name,
                &reason,
            );
        }
        let _ = record_routine_run(&RoutineRunRecord {
            run_id: Uuid::new_v4().to_string(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "paused".to_string(),
            started_at_unix_ms: now,
            finished_at_unix_ms: Some(now),
            thread_id: None,
            summary: Some(reason.clone()),
            changed_files_count: 0,
            retry_attempt,
            error: Some(reason.clone()),
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        if let Ok(mut in_flight) = in_flight_routines().lock() {
            in_flight.remove(routine_id);
        }
        return Err(RoutineCommandError::new(err_code, &reason));
    }

    let launch_now = now_ms();
    let (thread_id, run_id) = match launch_routine_chat_turn(
        agent_id,
        routine_id,
        routine,
        provider,
        &name,
        &prompt,
        workspace.as_deref(),
        &permission_mode,
        Some(&agent_profile),
        worktree_ctx.as_ref(),
    ) {
        Ok(pair) => pair,
        Err(err) => {
            if let Some(wt) = worktree_ctx.as_ref() {
                cleanup_routine_worktree_ctx(wt, true);
            }
            let _ = record_routine_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "failed".to_string(),
                started_at_unix_ms: launch_now,
                finished_at_unix_ms: Some(launch_now),
                thread_id: None,
                summary: Some(format!("Routine '{name}' could not start chat turn.")),
                changed_files_count: 0,
                retry_attempt,
                error: Some(err.message.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            update_routine_run_metadata(agent_id, routine_id, "failed", None, Some(&err.message));
            return Err(err);
        }
    };

    if let Ok(mut in_flight) = in_flight_routines().lock() {
        in_flight.insert(routine_id.to_string());
    }

    let wt_branch_str = worktree_ctx.as_ref().map(|w| w.worktree_branch.clone());
    let wt_path_str = worktree_ctx
        .as_ref()
        .map(|w| w.worktree_path.to_string_lossy().to_string());

    let _ = record_routine_run(&RoutineRunRecord {
        run_id: run_id.clone(),
        routine_id: routine_id.to_string(),
        agent_id: agent_id.to_string(),
        trigger_kind: trigger_kind.to_string(),
        status: "running".to_string(),
        started_at_unix_ms: launch_now,
        finished_at_unix_ms: None,
        thread_id: Some(thread_id.clone()),
        summary: Some(format!("Routine '{name}' running ({trigger_kind}).")),
        changed_files_count: 0,
        retry_attempt,
        error: None,
        worktree_branch: wt_branch_str,
        worktree_path: wt_path_str,
        commit_sha: None,
        approval_item_id: None,
        node_id: None,
    });

    {
        let mut list = routines().lock().unwrap();
        if let Some(record) = list
            .iter_mut()
            .find(|record| is_routine(record, agent_id, routine_id))
        {
            record["lastRunAtUnixMs"] = json!(launch_now);
            record["lastRunThreadId"] = json!(thread_id);
            record["lastRunStatus"] = json!("running");
            record["pendingApprovalItemId"] = Value::Null;
            record["lastError"] = Value::Null;
            if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                let next = next_run_after(&record["cadence"], launch_now);
                record["nextRunAtUnixMs"] = json!(next);
            }
        }
    }
    persist();

    spawn_routine_settlement_waiter(
        agent_id.to_string(),
        routine_id.to_string(),
        routine.clone(),
        provider,
        Some(agent_profile),
        trigger_kind.to_string(),
        thread_id.clone(),
        run_id.clone(),
        launch_now,
        retry_attempt,
        worktree_ctx,
        pre_run_base_sha,
        pending_precheck_fp,
    );

    Ok((thread_id, run_id))
}

