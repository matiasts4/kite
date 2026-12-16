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
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) fn maybe_extract_routine_suggestions_at(
    root: &Path,
    agent_id: &str,
    routine_id: Option<&str>,
    routine: &Value,
    assistant_text: &str,
) -> usize {
    if !matches!(
        effective_routine_mode(routine),
        "look_around" | "watch_pr" | "safe_background"
    ) {
        return 0;
    }
    let workspace = routine.get("workspaceId").and_then(Value::as_str);
    crate::agent_suggestions::extract_suggestions_from_output_at(
        root,
        agent_id,
        routine_id,
        workspace,
        assistant_text,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn fail_safe_background_post_run<R, U, D>(
    agent_id: &str,
    routine_id: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    wt: Option<&WorktreeRunContext>,
    err_msg: &str,
    mut record_run: R,
    mut update_meta: U,
    mut dispatch: D,
) -> bool
where
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
    D: FnMut(&str, bool),
{
    if let Some(wt_ctx) = wt {
        cleanup_routine_worktree_ctx(wt_ctx, true);
    }
    let now = now_ms();
    record_run(&RoutineRunRecord {
        run_id: cur_run_id.to_string(),
        routine_id: routine_id.to_string(),
        agent_id: agent_id.to_string(),
        trigger_kind: trigger_kind.to_string(),
        status: "failed".to_string(),
        started_at_unix_ms: cur_started_at,
        finished_at_unix_ms: Some(now),
        thread_id: Some(cur_thread_id.to_string()),
        summary: Some(err_msg.to_string()),
        changed_files_count: 0,
        retry_attempt: cur_attempt,
        error: Some(err_msg.to_string()),
        worktree_branch: None,
        worktree_path: None,
        commit_sha: None,
        approval_item_id: None,
        node_id: None,
    });
    update_meta("failed", None, Some(err_msg));
    dispatch(err_msg, true);
    true
}

#[allow(clippy::too_many_arguments)]
pub(super) fn park_routine_for_approval<F, R, U>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    name: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    assistant_text: &str,
    gate_kind: String,
    title: String,
    description: String,
    question: String,
    sensitive_modules: Vec<String>,
    target_paths: Vec<String>,
    diff_stat: String,
    wt: Option<&WorktreeRunContext>,
    gate_meta: Option<crate::agent_items::ApprovalGateDecisionMeta>,
    mut upsert_item: F,
    record_run: R,
    update_meta: U,
) -> bool
where
    F: FnMut(
        crate::agent_items::SensitiveApprovalWorkItemRequest,
        Option<crate::agent_items::ApprovalGateDecisionMeta>,
    ) -> Option<String>,
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
{
    let wt_branch = wt.map(|w| w.worktree_branch.clone());
    let wt_path_str = wt.map(|w| w.worktree_path.to_string_lossy().to_string());
    let changed_count = target_paths.len() as i64;
    let approval_item_id = upsert_item(
        crate::agent_items::SensitiveApprovalWorkItemRequest {
            agent_id: agent_id.to_string(),
            gate_kind,
            title: if title.is_empty() {
                format!("Routine '{name}' requires approval")
            } else {
                title
            },
            description: Some(description),
            question: Some(question),
            linked_thread_id: Some(cur_thread_id.to_string()),
            approval_request_id: None,
            linked_routine_id: Some(routine_id.to_string()),
            sensitive_modules,
            target_paths,
            command_preview: None,
            diff_stat: Some(diff_stat),
            worktree_branch: wt_branch.clone(),
            worktree_path: wt_path_str.clone(),
        },
        gate_meta,
    );
    finalize_waiting_approval_with(
        agent_id,
        routine_id,
        routine,
        trigger_kind,
        cur_run_id,
        cur_thread_id,
        cur_started_at,
        cur_attempt,
        assistant_text,
        changed_count,
        wt_branch.as_deref(),
        wt_path_str.as_deref(),
        approval_item_id.as_deref(),
        record_run,
        update_meta,
    );
    true
}

#[allow(clippy::too_many_arguments)]
pub(super) fn settle_safe_background_post_run_with<F, R, U, D>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    name: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    assistant_text: &str,
    background_preset: Option<&str>,
    commit_policy: &str,
    wt: Option<WorktreeRunContext>,
    target_dir: &Path,
    pre_run_base_sha: Option<&str>,
    pending_precheck_fp: Option<&str>,
    provider: Option<&str>,
    agent_profile: Option<&crate::persist::AgentProfile>,
    workspace_auto_commit: bool,
    estop_active: bool,
    upsert_item: F,
    mut record_run: R,
    mut update_meta: U,
    mut dispatch: D,
) -> bool
where
    F: FnMut(
        crate::agent_items::SensitiveApprovalWorkItemRequest,
        Option<crate::agent_items::ApprovalGateDecisionMeta>,
    ) -> Option<String>,
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
    D: FnMut(&str, bool),
{
    let custom_rules = if crate::persist::stores_initialized() {
        crate::agents::load_agent_autonomy_config(agent_id).sensitive_path_rules
    } else {
        Vec::new()
    };
    let base_sha = wt.as_ref().map(|w| w.base_sha.as_str()).or(pre_run_base_sha);
    let verdict = crate::routines_safety::evaluate_routine_post_run_gate(
        target_dir,
        base_sha,
        &custom_rules,
        commit_policy,
        background_preset,
    );
    match verdict {
        crate::routines_safety::RoutineSafetyVerdict::CleanNoChanges => {
            let is_worktree_run = wt.is_some();
            if let Some(wt_ctx) = wt.as_ref() {
                cleanup_routine_worktree_ctx(wt_ctx, false);
            }
            let effective_text = if is_worktree_run {
                "HEARTBEAT_OK"
            } else {
                assistant_text
            };
            let settled_clean = finalize_routine_turn_outcome_with(
                agent_id,
                routine_id,
                routine,
                trigger_kind,
                cur_run_id,
                cur_thread_id,
                cur_started_at,
                cur_attempt,
                true,
                effective_text,
                None,
                pending_precheck_fp,
                &mut record_run,
                archive_quiet_routine_thread,
                &mut dispatch,
            );
            if settled_clean {
                let status = if is_heartbeat_ok(effective_text) {
                    "quiet"
                } else {
                    "succeeded"
                };
                update_meta(status, None, None);
            }
            false
        }
        crate::routines_safety::RoutineSafetyVerdict::BlockedViolation { violations } => {
            let err_msg = format!(
                "Safety guardrail blocked routine changes: {}",
                violations.join("; ")
            );
            fail_safe_background_post_run(
                agent_id,
                routine_id,
                trigger_kind,
                cur_run_id,
                cur_thread_id,
                cur_started_at,
                cur_attempt,
                wt.as_ref(),
                &err_msg,
                record_run,
                update_meta,
                dispatch,
            )
        }
        crate::routines_safety::RoutineSafetyVerdict::NeedsApprovalDot {
            reason,
            gate_kind,
            sensitive_modules,
            target_paths,
            diff_stat,
        } => {
            let modules_label = if sensitive_modules.is_empty() {
                "protected scope".to_string()
            } else {
                sensitive_modules.join(", ")
            };
            park_routine_for_approval(
                agent_id,
                routine_id,
                routine,
                name,
                trigger_kind,
                cur_run_id,
                cur_thread_id,
                cur_started_at,
                cur_attempt,
                assistant_text,
                gate_kind,
                format!("Routine '{name}' requires approval ({modules_label})"),
                format!("{reason}\n\nDiff summary:\n{diff_stat}"),
                format!(
                    "Approve quarantined changes from routine '{name}' touching {modules_label}?"
                ),
                sensitive_modules,
                target_paths,
                diff_stat,
                wt.as_ref(),
                None,
                upsert_item,
                record_run,
                update_meta,
            )
        }
        crate::routines_safety::RoutineSafetyVerdict::ApprovedSafeChanges {
            changed_files,
            diff_stat,
        } => {
            let mut commit_sha = None;
            if commit_policy == "local_only_guarded" {
                let explicit_routine_mode = routine
                    .get("permissionMode")
                    .and_then(Value::as_str)
                    .and_then(crate::routines_safety::normalize_routine_autonomy_mode);
                let global_default_mode = crate::subagent_settings::get_subagent_settings()
                    .effective_default_access_mode();
                let ctx = crate::autonomy::AutonomyContext {
                    estop_active,
                    provider,
                    routine_mode: explicit_routine_mode,
                    agent_default_mode: agent_profile.and_then(|a| a.default_mode.as_deref()),
                    global_default_mode: Some(global_default_mode),
                    workspace_routine_auto_commit: workspace_auto_commit,
                    ..Default::default()
                };
                let branch = crate::routines_safety::current_git_branch(target_dir)
                    .or_else(|| wt.as_ref().map(|w| w.worktree_branch.clone()));
                let res = crate::autonomy::resolve_effective_autonomy(
                    &ctx,
                    &crate::autonomy::AutonomyAction::RoutineLocalCommitMerge {
                        branch,
                        commit_policy: commit_policy.to_string(),
                    },
                );
                crate::autonomy::record_autonomy_gate_event(&res, provider);
                match res.outcome {
                    crate::autonomy::AutonomyOutcome::Deny => {
                        return fail_safe_background_post_run(
                            agent_id,
                            routine_id,
                            trigger_kind,
                            cur_run_id,
                            cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            wt.as_ref(),
                            &res.reason,
                            record_run,
                            update_meta,
                            dispatch,
                        );
                    }
                    crate::autonomy::AutonomyOutcome::Ask => {
                        let gate_kind = if wt.is_some() {
                            "worktree_merge_approval".to_string()
                        } else {
                            "commit_approval".to_string()
                        };
                        return park_routine_for_approval(
                            agent_id,
                            routine_id,
                            routine,
                            name,
                            trigger_kind,
                            cur_run_id,
                            cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            assistant_text,
                            gate_kind,
                            format!(
                                "Routine '{name}' requires approval ({})",
                                res.deciding_label
                            ),
                            format!("{}: {}\n\nDiff summary:\n{diff_stat}", res.deciding_label, res.reason),
                            format!(
                                "Approve local commit/merge for routine '{name}'? ({}: {})",
                                res.deciding_label, res.reason
                            ),
                            vec![res.deciding_label.clone()],
                            changed_files,
                            diff_stat,
                            wt.as_ref(),
                            Some(crate::agent_items::ApprovalGateDecisionMeta::from_resolution(&res)),
                            upsert_item,
                            record_run,
                            update_meta,
                        );
                    }
                    crate::autonomy::AutonomyOutcome::Allow => {}
                }

                if let Ok(uncommitted) =
                    crate::routines_safety::collect_repo_uncommitted_files(target_dir)
                {
                    if !uncommitted.is_empty() {
                        let subject = format!(
                            "chore(routine): {}",
                            name.chars().take(72).collect::<String>()
                        );
                        match crate::routines_safety::execute_guarded_local_commit(
                            target_dir,
                            &uncommitted,
                            &subject,
                            &custom_rules,
                        ) {
                            Ok(sha) => commit_sha = Some(sha),
                            Err(err) => {
                                return fail_safe_background_post_run(
                                    agent_id,
                                    routine_id,
                                    trigger_kind,
                                    cur_run_id,
                                    cur_thread_id,
                                    cur_started_at,
                                    cur_attempt,
                                    wt.as_ref(),
                                    &err,
                                    record_run,
                                    update_meta,
                                    dispatch,
                                );
                            }
                        }
                    }
                }
                if commit_sha.is_none() {
                    if let Some(base) = base_sha {
                        let scan_dir = wt
                            .as_ref()
                            .map(|w| w.worktree_path.as_path())
                            .unwrap_or(target_dir);
                        if let Ok(head_sha) = read_git_head_sha(scan_dir) {
                            if head_sha != base {
                                commit_sha = Some(head_sha);
                            }
                        }
                    }
                }
            }

            let now = now_ms();
            let (cleaned, suggestion_count) = extract_clean_routine_summary_and_count(assistant_text);
            let check_outcome = if commit_sha.is_some() {
                "committed_in_worktree"
            } else {
                "staged_for_review"
            };
            let summary_text = if !cleaned.is_empty() {
                let mut base = cleaned.chars().take(1800).collect::<String>();
                if let Some(wt_ctx) = wt.as_ref() {
                    if !base.contains(&wt_ctx.worktree_branch) {
                        base.push_str(&format!(
                            "\n[worktreeBranch: {} | changedFiles: {} | outcome: {}]",
                            wt_ctx.worktree_branch,
                            changed_files.len(),
                            check_outcome
                        ));
                    }
                }
                base
            } else if suggestion_count > 0 {
                let plural = if suggestion_count == 1 { "" } else { "s" };
                format!("{suggestion_count} proposal{plural} ready to review.")
            } else if let Some(wt_ctx) = wt.as_ref() {
                format!(
                    "Routine '{name}' completed with {} safe change(s) on {} ({check_outcome}).\n{}",
                    changed_files.len(),
                    wt_ctx.worktree_branch,
                    diff_stat
                )
            } else {
                format!(
                    "Routine '{name}' committed {} safe change(s) locally.\n{}",
                    changed_files.len(),
                    diff_stat
                )
            };
            record_run(&RoutineRunRecord {
                run_id: cur_run_id.to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "succeeded".to_string(),
                started_at_unix_ms: cur_started_at,
                finished_at_unix_ms: Some(now),
                thread_id: Some(cur_thread_id.to_string()),
                summary: Some(summary_text.clone()),
                changed_files_count: changed_files.len() as i64,
                retry_attempt: cur_attempt,
                error: None,
                worktree_branch: wt.as_ref().map(|w| w.worktree_branch.clone()),
                worktree_path: wt
                    .as_ref()
                    .map(|w| w.worktree_path.to_string_lossy().to_string()),
                commit_sha,
                approval_item_id: None,
                node_id: effective_routine_node_id(routine),
            });
            update_meta("succeeded", None, None);
            if let Some(fp) = pending_precheck_fp {
                persist_routine_precheck_fingerprint(agent_id, routine_id, fp);
            }
            dispatch(&summary_text, false);
            false
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn settle_safe_background_post_run(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    name: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    assistant_text: &str,
    background_preset: Option<&str>,
    commit_policy: &str,
    wt: Option<WorktreeRunContext>,
    target_dir: &Path,
    pre_run_base_sha: Option<&str>,
    pending_precheck_fp: Option<&str>,
    provider: Option<&str>,
    agent_profile: Option<&crate::persist::AgentProfile>,
) -> bool {
    let resolved_ws_id = routine
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let repo_dir = wt
                .as_ref()
                .map(|w| w.repo_root.as_path())
                .unwrap_or(target_dir);
            crate::agents::find_matching_workspace_id_for_place(&repo_dir.to_string_lossy())
        });
    let workspace_auto_commit =
        crate::autonomy::is_workspace_routine_auto_commit_enabled(resolved_ws_id.as_deref());
    let estop_active = crate::estop::is_estop_active();
    settle_safe_background_post_run_with(
        agent_id,
        routine_id,
        routine,
        name,
        trigger_kind,
        cur_run_id,
        cur_thread_id,
        cur_started_at,
        cur_attempt,
        assistant_text,
        background_preset,
        commit_policy,
        wt,
        target_dir,
        pre_run_base_sha,
        pending_precheck_fp,
        provider,
        agent_profile,
        workspace_auto_commit,
        estop_active,
        |req, gate_meta| {
            crate::agent_items::upsert_sensitive_approval_work_item_with_gate_meta(
                req,
                false,
                gate_meta.as_ref(),
            )
            .ok()
            .and_then(|v| {
                v.pointer("/item/id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
        },
        |rec| {
            let _ = record_routine_run(rec);
        },
        |status, pending_id, err| {
            update_routine_run_metadata(agent_id, routine_id, status, pending_id, err);
        },
        |summary_text, failed| {
            dispatch_output_actions(
                agent_id,
                routine_id,
                routine,
                Some(cur_thread_id),
                summary_text,
                failed,
                0,
            );
        },
    )
}

