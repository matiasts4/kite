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
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) struct InFlightRoutineGuard(pub(super) String);

impl Drop for InFlightRoutineGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight_routines().lock() {
            set.remove(&self.0);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum RoutineTurnSettlement {
    Succeeded {
        assistant_text: String,
    },
    WaitingApproval {
        assistant_text: String,
    },
    Failed {
        timed_out: bool,
        assistant_text: String,
        error: String,
    },
}

#[derive(Debug, Clone)]
pub(super) struct WorktreeRunContext {
    pub(super) repo_root: PathBuf,
    pub(super) worktree_path: PathBuf,
    pub(super) worktree_branch: String,
    pub(super) base_sha: String,
    pub(super) workspace_backend: crate::workspace_backend::WorkspaceBackendKind,
    pub(super) workspace_tx_id: Option<String>,
    pub(super) workspace_env: std::collections::BTreeMap<String, String>,
}

pub(super) fn classify_thread_settlement_status<F>(
    status: &str,
    assistant_text: String,
    failure_msg: Option<String>,
    thread_tail_fn: F,
) -> RoutineTurnSettlement
where
    F: FnOnce() -> String,
{
    if status == "waiting" {
        return RoutineTurnSettlement::WaitingApproval { assistant_text };
    }
    if status == "error" {
        let err = failure_msg
            .or_else(|| {
                let tail = thread_tail_fn();
                (!tail.trim().is_empty()).then_some(tail)
            })
            .unwrap_or_else(|| "Routine turn failed.".to_string());
        return RoutineTurnSettlement::Failed {
            timed_out: false,
            assistant_text,
            error: err,
        };
    }
    RoutineTurnSettlement::Succeeded { assistant_text }
}

pub(super) fn await_routine_turn_settlement(
    thread_id: &str,
    run_id: &str,
    timeout: Duration,
) -> RoutineTurnSettlement {
    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    {
        let Ok(mut live) = crate::chat::runtime::live_turns().lock() else {
            return RoutineTurnSettlement::Failed {
                timed_out: false,
                assistant_text: String::new(),
                error: "live_turns lock poisoned".to_string(),
            };
        };
        loop {
            let finished = match live.runs.get(run_id) {
                Some(run) => run.finished,
                None => true,
            };
            if finished {
                break;
            }
            let now = Instant::now();
            if now >= deadline {
                timed_out = true;
                break;
            }
            let remaining = deadline.saturating_duration_since(now);
            let Ok((guard, wait_res)) = crate::chat::runtime::live_cv().wait_timeout(live, remaining) else {
                return RoutineTurnSettlement::Failed {
                    timed_out: false,
                    assistant_text: String::new(),
                    error: "live_cv wait failed".to_string(),
                };
            };
            live = guard;
            if wait_res.timed_out()
                && Instant::now() >= deadline
                && live.runs.get(run_id).is_some_and(|r| !r.finished)
            {
                timed_out = true;
                break;
            }
        }
    }

    if timed_out {
        crate::chat::cancel_turn(thread_id);
        let msg = format!("Routine turn timed out after {}s.", timeout.as_secs());
        return RoutineTurnSettlement::Failed {
            timed_out: true,
            assistant_text: String::new(),
            error: msg,
        };
    }

    let (status, failure_msg) = {
        let Ok(all) = crate::persist::threads().lock() else {
            return RoutineTurnSettlement::Failed {
                timed_out: false,
                assistant_text: String::new(),
                error: "threads lock poisoned".to_string(),
            };
        };
        let thread = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id));
        let status = thread
            .and_then(|t| t.get("status").and_then(Value::as_str))
            .unwrap_or("idle")
            .to_string();
        let failure_msg = thread
            .and_then(|t| t.pointer("/turnFailure/message").and_then(Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        (status, failure_msg)
    };

    let assistant_text = crate::chat::subagents::extract_final_assistant_text(thread_id);
    classify_thread_settlement_status(&status, assistant_text, failure_msg, || {
        crate::dispatch_wire::protocol::thread_tail(thread_id)
    })
}

pub(super) fn archive_quiet_routine_thread(thread_id: &str, now: i64) {
    let mut updated = false;
    if let Ok(mut list) = crate::persist::threads().lock() {
        if let Some(thread) = list
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            thread["archived"] = json!(true);
            thread["archivedAtUnixMs"] = json!(now);
            thread["ephemeral"] = json!(true);
            crate::chat::threads::touch(thread);
            updated = true;
        }
    }
    if updated {
        persist();
        crate::host_events::emit_gui_and_remote_event(
            "kite:threads-changed",
            "thread.archived",
            &json!({
                "threadId": thread_id,
                "archived": true,
                "archivedAtUnixMs": now,
                "quietRoutine": true,
            }),
        );
        if let Some(summary) = crate::remote::events::thread_summary_snapshot(thread_id) {
            crate::remote::publish_remote_event("thread.summary_updated", summary);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn launch_routine_chat_turn(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    provider: &str,
    name: &str,
    prompt: &str,
    workspace: Option<&str>,
    permission_mode: &str,
    agent_profile: Option<&crate::persist::AgentProfile>,
    worktree_ctx: Option<&WorktreeRunContext>,
) -> RoutineResult<(String, String)> {
    let resolved_cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace);
    let explicit_place_roots = agent_profile
        .map(|a| crate::agents::resolve_agent_place_roots_only(&a.place_display_names))
        .unwrap_or_default();
    let effective_thread_ws: Option<String> = resolved_cwd
        .as_deref()
        .and_then(|p| crate::agents::find_matching_workspace_id_for_place(&p.to_string_lossy()))
        .or_else(|| {
            if explicit_place_roots.is_empty() {
                workspace
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            } else {
                agent_profile.and_then(|profile| {
                    crate::agents::resolve_agent_default_workspace_id(None, profile)
                })
            }
        });
    let thread = crate::chat::create_thread(
        Some(agent_id),
        &format!("Routine: {name}"),
        provider,
        effective_thread_ws.as_deref(),
    );
    let thread_id = thread
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if thread_id.is_empty() {
        return Err(RoutineCommandError::new(
            "routine_run_failed",
            "The routine could not create a chat thread.",
        ));
    }

    let mut patch = json!({
        "provider": provider,
        "mode": permission_mode,
        "routineId": routine_id,
    });
    if let Some(ag) = agent_profile {
        if let Some(model) = ag.default_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            patch["model"] = json!(model);
        }
        if !ag.default_provider_options.is_empty() {
            patch["providerOptions"] = json!(ag.default_provider_options);
            if let Some(effort) = ag
                .default_provider_options
                .iter()
                .find(|o| o.get("id").and_then(Value::as_str) == Some("effort"))
                .and_then(|o| o.get("value").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                patch["effort"] = json!(effort);
            }
        }
    }
    crate::chat::configure_thread(&thread_id, &patch);

    {
        let mut updated = false;
        if let Ok(mut all) = crate::persist::threads().lock() {
            if let Some(t) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
            {
                t["routineId"] = json!(routine_id);
                t["titleOrigin"] = json!("routine");
                t["ephemeral"] = json!(true);
                if let Some(wt) = worktree_ctx {
                    let wt_str = wt.worktree_path.to_string_lossy().to_string();
                    t["workspaceMode"] = json!("branch");
                    t["worktreePath"] = json!(wt_str);
                    t["workingDirectory"] = json!(wt_str);
                    t["workspaceBackend"] = json!(wt.workspace_backend.as_str());
                    if let Some(ref tx_id) = wt.workspace_tx_id {
                        t["workspaceTxId"] = json!(tx_id);
                    }
                    if !wt.workspace_env.is_empty() {
                        t["workspaceEnv"] = json!(wt.workspace_env);
                    }
                } else if let Some(cwd) = resolved_cwd.clone() {
                    if t.get("workingDirectory")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .is_none()
                    {
                        t["workingDirectory"] = json!(cwd.to_string_lossy().to_string());
                    }
                }
                crate::chat::threads::touch(t);
                updated = true;
            }
        }
        if updated {
            persist();
        }
    }

    let started = crate::chat::start_turn(
        &thread_id,
        Some(agent_id),
        prompt,
        Vec::new(),
        Some(routine_id),
    );
    let run_id = started
        .get("runId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if run_id.is_empty() {
        return Err(RoutineCommandError::new(
            "routine_run_failed",
            "The routine could not start a chat run.",
        ));
    }
    let _ = routine;
    Ok((thread_id, run_id))
}

