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
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;
use super::once_wait::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_routine_settlement_waiter(
    agent_id: String,
    routine_id: String,
    routine: Value,
    provider: &'static str,
    agent_profile: Option<crate::persist::AgentProfile>,
    trigger_kind: String,
    initial_thread_id: String,
    initial_run_id: String,
    initial_started_at: i64,
    initial_retry_attempt: i64,
    initial_worktree: Option<WorktreeRunContext>,
    initial_base_sha: Option<String>,
    pending_precheck_fp: Option<String>,
) {
    let max_retries = routine
        .get("maxRetries")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(3) as i64;
    let timeout = crate::chat::runtime::spawn::autonomous_outer_wait_timeout(
        crate::agents::load_agent_autonomy_config(&agent_id).max_duration_secs,
        1800,
    );
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine")
        .to_string();
    let prompt = compile_routine_prompt(&agent_id, &routine);
    let workspace = routine
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let permission_mode = effective_permission_mode(&routine);
    let background_preset = effective_background_preset(&routine).map(str::to_string);
    let commit_policy = effective_commit_policy(&routine).to_string();

    std::thread::spawn(move || {
        let _guard = InFlightRoutineGuard(routine_id.clone());
        let mut cur_thread_id = initial_thread_id;
        let mut cur_run_id = initial_run_id;
        let mut cur_started_at = initial_started_at;
        let mut cur_attempt = initial_retry_attempt;
        let mut cur_worktree = initial_worktree;
        let cur_base_sha = initial_base_sha;

        loop {
            let settlement =
                await_routine_turn_settlement(&cur_thread_id, &cur_run_id, timeout);

            match settlement {
                RoutineTurnSettlement::WaitingApproval { assistant_text } => {
                    let active_item_id = find_active_approval_item_id_for_routine(
                        &agent_id,
                        &routine_id,
                        &cur_thread_id,
                    );
                    let wt_branch = cur_worktree.as_ref().map(|w| w.worktree_branch.clone());
                    let wt_path = cur_worktree
                        .as_ref()
                        .map(|w| w.worktree_path.to_string_lossy().to_string());
                    finalize_waiting_approval_with(
                        &agent_id,
                        &routine_id,
                        &routine,
                        &trigger_kind,
                        &cur_run_id,
                        &cur_thread_id,
                        cur_started_at,
                        cur_attempt,
                        &assistant_text,
                        0,
                        wt_branch.as_deref(),
                        wt_path.as_deref(),
                        active_item_id.as_deref(),
                        |rec| {
                            let _ = record_routine_run(rec);
                        },
                        |status, pending_id, err| {
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                status,
                                pending_id,
                                err,
                            );
                        },
                    );
                    break;
                }
                RoutineTurnSettlement::Succeeded { assistant_text } => {
                    if let Some(wt) = cur_worktree.take() {
                        let target_dir = wt.worktree_path.clone();
                        let halt = settle_safe_background_post_run(
                            &agent_id,
                            &routine_id,
                            &routine,
                            &name,
                            &trigger_kind,
                            &cur_run_id,
                            &cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            &assistant_text,
                            background_preset.as_deref(),
                            &commit_policy,
                            Some(wt),
                            &target_dir,
                            cur_base_sha.as_deref(),
                            pending_precheck_fp.as_deref(),
                            Some(provider),
                            agent_profile.as_ref(),
                        );
                        if halt {
                            break;
                        }
                    } else if effective_routine_mode(&routine) == "safe_background"
                        && commit_policy == "local_only_guarded"
                    {
                        let cwd = resolve_routine_cwd_for_agent(
                            Some(&agent_id),
                            workspace.as_deref(),
                        );
                        if let Some(repo_root) = cwd
                            .as_deref()
                            .and_then(crate::chat::subagents::resolve_canonical_git_repo_root)
                        {
                            let halt = settle_safe_background_post_run(
                                &agent_id,
                                &routine_id,
                                &routine,
                                &name,
                                &trigger_kind,
                                &cur_run_id,
                                &cur_thread_id,
                                cur_started_at,
                                cur_attempt,
                                &assistant_text,
                                background_preset.as_deref(),
                                &commit_policy,
                                None,
                                &repo_root,
                                cur_base_sha.as_deref(),
                                pending_precheck_fp.as_deref(),
                                Some(provider),
                                agent_profile.as_ref(),
                            );
                            if halt {
                                break;
                            }
                        } else {
                            let err_msg = "Safe background commit routine requires a valid Git workspace.".to_string();
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                "failed",
                                None,
                                Some(&err_msg),
                            );
                            dispatch_output_actions(
                                &agent_id,
                                &routine_id,
                                &routine,
                                Some(&cur_thread_id),
                                &err_msg,
                                true,
                                0,
                            );
                            break;
                        }
                    } else {
                        let settled_clean = finalize_routine_turn_outcome_with(
                            &agent_id,
                            &routine_id,
                            &routine,
                            &trigger_kind,
                            &cur_run_id,
                            &cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            true,
                            &assistant_text,
                            None,
                            pending_precheck_fp.as_deref(),
                            |rec| {
                                let _ = record_routine_run(rec);
                            },
                            archive_quiet_routine_thread,
                            |summary_text, failed| {
                                dispatch_output_actions(
                                    &agent_id,
                                    &routine_id,
                                    &routine,
                                    Some(&cur_thread_id),
                                    summary_text,
                                    failed,
                                    0,
                                );
                            },
                        );
                        if settled_clean {
                            let status = if is_heartbeat_ok(&assistant_text) {
                                "quiet"
                            } else {
                                "succeeded"
                            };
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                status,
                                None,
                                None,
                            );
                        }
                    }

                    let _ = maybe_extract_routine_suggestions_at(
                        &crate::agent_mind::agents_root(),
                        &agent_id,
                        Some(&routine_id),
                        &routine,
                        &assistant_text,
                    );
                    let (disabled_one_shot, once_wait_item) = {
                        let mut list = routines().lock().unwrap();
                        let one_shot = apply_oneshot_disable_in_list(&mut list, &agent_id, &routine_id);
                        let (once_done, linked_item) =
                            complete_once_wait_in_list(&mut list, &agent_id, &routine_id, "event");
                        (one_shot || once_done, linked_item)
                    };
                    if disabled_one_shot {
                        persist();
                    }
                    if let Some(item_id) = once_wait_item {
                        notify_wait_ended_for_item(&agent_id, &item_id, "event", now_ms());
                    }
                    break;
                }
                RoutineTurnSettlement::Failed {
                    timed_out: _,
                    assistant_text,
                    error,
                } => {
                    if let Some(wt) = cur_worktree.take() {
                        cleanup_routine_worktree_ctx(&wt, false);
                    }
                    let _ = finalize_routine_turn_outcome_with(
                        &agent_id,
                        &routine_id,
                        &routine,
                        &trigger_kind,
                        &cur_run_id,
                        &cur_thread_id,
                        cur_started_at,
                        cur_attempt,
                        false,
                        &assistant_text,
                        Some(&error),
                        None,
                        |rec| {
                            let _ = record_routine_run(rec);
                        },
                        archive_quiet_routine_thread,
                        |summary_text, failed| {
                            dispatch_output_actions(
                                &agent_id,
                                &routine_id,
                                &routine,
                                Some(&cur_thread_id),
                                summary_text,
                                failed,
                                0,
                            );
                        },
                    );

                    let quota_held = is_quota_or_rate_limit_error(&error)
                        || is_quota_or_rate_limit_error(&assistant_text);
                    if quota_held || cur_attempt >= max_retries {
                        let err_summary = if !error.trim().is_empty() {
                            error
                        } else {
                            let t = assistant_text.trim();
                            if !t.is_empty() {
                                t.chars().take(1000).collect()
                            } else {
                                format!("Routine '{name}' failed ({trigger_kind}).")
                            }
                        };
                        dispatch_output_actions(
                            &agent_id,
                            &routine_id,
                            &routine,
                            Some(&cur_thread_id),
                            &err_summary,
                            true,
                            0,
                        );
                        break;
                    }

                    let next_attempt = cur_attempt + 1;
                    let delay_secs = retry_backoff_secs(next_attempt as u32);
                    if delay_secs > 0 {
                        std::thread::sleep(Duration::from_secs(delay_secs));
                    }

                    let retry_now = now_ms();
                    match launch_routine_chat_turn(
                        &agent_id,
                        &routine_id,
                        &routine,
                        provider,
                        &name,
                        &prompt,
                        workspace.as_deref(),
                        &permission_mode,
                        agent_profile.as_ref(),
                        None,
                    ) {
                        Ok((next_tid, next_rid)) => {
                            cur_thread_id = next_tid;
                            cur_run_id = next_rid;
                            cur_started_at = retry_now;
                            cur_attempt = next_attempt;

                            let _ = record_routine_run(&RoutineRunRecord {
                                run_id: cur_run_id.clone(),
                                routine_id: routine_id.clone(),
                                agent_id: agent_id.clone(),
                                trigger_kind: trigger_kind.clone(),
                                status: "running".to_string(),
                                started_at_unix_ms: cur_started_at,
                                finished_at_unix_ms: None,
                                thread_id: Some(cur_thread_id.clone()),
                                summary: Some(format!(
                                    "Routine '{name}' retrying (attempt {next_attempt}) on {trigger_kind}."
                                )),
                                changed_files_count: 0,
                                retry_attempt: cur_attempt,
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
                                    .find(|record| is_routine(record, &agent_id, &routine_id))
                                {
                                    record["lastRunAtUnixMs"] = json!(retry_now);
                                    record["lastRunThreadId"] = json!(cur_thread_id);
                                    record["lastRunStatus"] = json!("running");
                                    record["lastError"] = Value::Null;
                                }
                            }
                            persist();
                        }
                        Err(err) => {
                            let _ = record_routine_run(&RoutineRunRecord {
                                run_id: Uuid::new_v4().to_string(),
                                routine_id: routine_id.clone(),
                                agent_id: agent_id.clone(),
                                trigger_kind: trigger_kind.clone(),
                                status: "failed".to_string(),
                                started_at_unix_ms: retry_now,
                                finished_at_unix_ms: Some(retry_now),
                                thread_id: Some(cur_thread_id.clone()),
                                summary: Some(err.message.clone()),
                                changed_files_count: 0,
                                retry_attempt: next_attempt,
                                error: Some(err.message.clone()),
                                worktree_branch: None,
                                worktree_path: None,
                                commit_sha: None,
                                approval_item_id: None,
                                node_id: None,
                            });
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                "failed",
                                None,
                                Some(&err.message),
                            );
                            dispatch_output_actions(
                                &agent_id,
                                &routine_id,
                                &routine,
                                Some(&cur_thread_id),
                                &err.message,
                                true,
                                0,
                            );
                            break;
                        }
                    }
                }
            }
        }
    });
}

