use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::sync::Notify;

use super::*;
use crate::acp::extract_mentions;
use crate::chat::models::{default_mode, provider_ok};
use crate::chat::subagents::{
    agent_profile_requires_user_plugins, emit_swarm_event, provision_subagent_worktree,
    register_swarm_worker_subagent_run, remembered_provider_defaults, resolve_git_repo_root,
    resolve_subagent_daemon_tier, set_thread_effort_option, try_remove_clean_worktree,
    SwarmBoardPost, SwarmChannel, SwarmMember, SwarmState,
};
use crate::chat::threads::blank_thread;
use crate::chat::threads::touch;
use crate::chat::utils::now_ms;
use crate::dispatch::cli::{SwarmChannelAction, SwarmCommand};
use crate::dispatch::types::DispatchError;
use crate::persist::{persist, roaming_app_dir, threads, workspace_path};

pub fn default_turn_launcher(child_thread_id: &str, prompt: &str) -> Result<(), String> {
    crate::chat::kill_registry::launch_child_thread_turn(child_thread_id, prompt)
}

pub(super) fn invoke_launcher(
    launcher: Option<SwarmTurnLauncher<'_>>,
    child_thread_id: &str,
    prompt: &str,
) -> Result<(), String> {
    if crate::chat::kill_registry::is_thread_killed(child_thread_id) {
        return Err("member thread was killed".to_string());
    }
    match launcher {
        Some(f) => f(child_thread_id, prompt),
        None => default_turn_launcher(child_thread_id, prompt),
    }
}

pub(crate) struct PreparedSwarmWorker {
    pub(crate) child_id: String,
    pub(crate) child_thread: Value,
    pub(super) provider: String,
    pub(super) model: Option<String>,
    pub(super) effort: Option<String>,
    pub(super) worktree_path: Option<String>,
    pub(super) workspace_mode: String,
    pub(super) workspace_backend: crate::workspace_backend::WorkspaceBackendKind,
    pub(super) workspace_tx_id: Option<String>,
    pub(super) daemon_tier: Option<String>,
    pub(super) fork_digest: Option<String>,
}

fn truncate_digest_text(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    let mut count = 0usize;
    let mut end = trimmed.len();
    for (idx, _) in trimmed.char_indices() {
        if count == max_chars {
            end = idx;
            break;
        }
        count += 1;
    }
    if end < trimmed.len() {
        format!("{}…", &trimmed[..end])
    } else {
        trimmed.to_string()
    }
}

fn build_fork_context_digest(items: &[Value]) -> Option<String> {
    let mut entries: Vec<String> = Vec::new();
    for item in items.iter().rev() {
        if entries.len() >= 8 {
            break;
        }
        let kind = item
            .get("kind")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !matches!(kind, "user" | "assistant") {
            continue;
        }
        let raw_text = item
            .get("text")
            .and_then(Value::as_str)
            .or_else(|| item.get("content").and_then(Value::as_str))
            .map(str::trim)
            .unwrap_or("");
        if raw_text.is_empty() {
            continue;
        }
        entries.push(format!("- [{kind}] {}", truncate_digest_text(raw_text, 480)));
    }
    if entries.is_empty() {
        return None;
    }
    entries.reverse();
    let joined = entries.join("\n");
    Some(truncate_digest_text(&joined, 3200))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare_swarm_member_thread(
    coord_thread_id: &str,
    swarm_id: &str,
    name: &str,
    provider_override: Option<&str>,
    model_override: Option<&str>,
    effort_override: Option<&str>,
    mode_override: Option<&str>,
    agent_id: Option<&str>,
    workspace_mode: &str,
    role_label: Option<&str>,
    fork_source: Option<&str>,
    fork_source_thread_id: Option<&str>,
    fallback_cwd: Option<&str>,
) -> Result<PreparedSwarmWorker, DispatchError> {
    let (
        coord_provider,
        coord_model,
        coord_ws_id,
        coord_raw_cwd,
        coord_routine_id,
        coord_campaign_id,
        coord_explicit_mode,
        coord_profile_id,
    ) = threads()
        .lock()
        .ok()
        .map(|all| {
            let rid = crate::chat::runtime::pipeline::resolve_thread_routine_id_from_list(
                &all,
                coord_thread_id,
            );
            if let Some(c) = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(coord_thread_id))
            {
                let cp = c.get("provider").and_then(Value::as_str).map(str::to_string);
                let cm = c.get("model").and_then(Value::as_str).map(str::to_string);
                let cws = c.get("workspaceId").and_then(Value::as_str).map(str::to_string);
                let ccwd = c
                    .get("worktreePath")
                    .or_else(|| c.get("workingDirectory"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let ccamp = c
                    .get("campaignId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let cprof = c
                    .get("profileId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let is_user_mode = c
                    .get("modeSource")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.eq_ignore_ascii_case("user"));
                let cmode = if is_user_mode || rid.is_some() {
                    c.get("mode")
                        .and_then(Value::as_str)
                        .and_then(crate::subagent_settings::normalize_access_mode)
                        .map(str::to_string)
                } else {
                    None
                };
                (cp, cm, cws, ccwd, rid, ccamp, cmode, cprof)
            } else {
                (None, None, None, None, rid, None, None, None)
            }
        })
        .unwrap_or((None, None, None, None, None, None, None, None));
    let coord_cwd = coord_raw_cwd.or_else(|| coord_ws_id.as_deref().and_then(workspace_path));

    let explicit_model_override = model_override
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"));

    let (settings_prov, settings_model, settings_effort) =
        crate::subagent_settings::get_subagent_settings().resolve_role_selection_defaults(
            role_label,
            provider_override,
            explicit_model_override,
            effort_override,
        );

    let raw_provider = settings_prov
        .as_deref()
        .or(provider_override)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
        .map(str::to_ascii_lowercase)
        .or_else(|| coord_provider.clone())
        .unwrap_or_else(|| "antigravity".to_string());
    let Some(canon_provider) = crate::chat::models::canonical_thread_provider_id(&raw_provider)
    else {
        return Err(DispatchError::BadArgs);
    };
    let provider = canon_provider.to_string();

    if let Some(explicit_model) = explicit_model_override {
        crate::chat::models::validate_provider_model_selection(&provider, explicit_model)
            .map_err(|_| DispatchError::BadArgs)?;
    }

    let (remembered_model, _remembered_effort) = remembered_provider_defaults(&provider);
    let requested_model = settings_model
        .or_else(|| explicit_model_override.map(str::to_string))
        .or_else(|| {
            let available_ids = if cfg!(test) {
                crate::chat::models::cached_provider_model_ids(&provider)
            } else {
                let cached = crate::chat::models::cached_provider_model_ids(&provider);
                if !cached.is_empty() {
                    cached
                } else {
                    crate::chat::models::provider_models(&provider, false)
                        .get("models")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_string))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default()
                }
            };
            crate::subagent_settings::pick_lightweight_model_for_provider(
                &provider,
                &available_ids,
                coord_model.as_deref(),
            )
        })
        .or_else(|| {
            remembered_model
                .clone()
                .filter(|m| !crate::subagent_settings::is_heavy_or_deep_thinking_model(m))
        });

    let child_id = uuid::Uuid::new_v4().to_string();
    let short_id: String = child_id.chars().filter(|c| *c != '-').take(8).collect();
    let title = role_label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("@{name} ({provider})"));

    let profile_id = agent_id
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut child = blank_thread(
        &child_id,
        profile_id,
        &title,
        &provider,
        coord_ws_id.as_deref(),
    );
    child["model"] = requested_model
        .as_ref()
        .map(|m| json!(m))
        .unwrap_or(Value::Null);
    let explicit_mode = mode_override
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let effective_agent_id = profile_id.or(coord_profile_id.as_deref());
    let agent_default_mode = effective_agent_id.and_then(|aid| {
        crate::persist::agents()
            .lock()
            .ok()
            .and_then(|list| {
                list.iter()
                    .find(|a| a.id == aid)
                    .and_then(|a| a.default_mode.as_deref())
                    .and_then(crate::subagent_settings::normalize_access_mode)
                    .map(str::to_string)
            })
    });
    let resolved_mode = explicit_mode
        .map(|m| {
            crate::subagent_settings::normalize_access_mode(m)
                .unwrap_or(m)
                .to_string()
        })
        .or(coord_explicit_mode)
        .or(agent_default_mode)
        .unwrap_or_else(|| {
            let global = crate::subagent_settings::global_default_access_mode();
            if global.is_empty() {
                default_mode(&provider).to_string()
            } else {
                global
            }
        });
    child["mode"] = json!(resolved_mode);
    child["modeSource"] = json!(if explicit_mode.is_some() {
        "user"
    } else {
        "inherited"
    });
    child["startedByAgent"] = json!(true);
    child["sideChat"] = json!(true);
    child["parentThreadId"] = json!(coord_thread_id);
    child["swarmParentThreadId"] = json!(coord_thread_id);
    child["swarmId"] = json!(swarm_id);
    child["swarmMemberName"] = json!(name);
    child["workspaceMode"] = json!(workspace_mode);
    if let Some(r) = role_label {
        child["subagentRole"] = json!(r);
    }
    if let Some(ref rid) = coord_routine_id {
        child["routineId"] = json!(rid);
    }
    if let Some(ref cid) = coord_campaign_id {
        child["campaignId"] = json!(cid);
    }
    let requires_user_plugins = agent_profile_requires_user_plugins(profile_id);
    let resolved_tier = resolve_subagent_daemon_tier(role_label, None, requires_user_plugins);
    let daemon_tier = Some(resolved_tier.to_string());
    if provider.eq_ignore_ascii_case("antigravity") || provider.eq_ignore_ascii_case("agy") {
        child["daemonTier"] = json!(resolved_tier);
    }
    let sanitized_effort = crate::subagent_settings::sanitize_subagent_effort(
        &provider,
        requested_model.as_deref(),
        coord_model.as_deref(),
        settings_effort.as_deref(),
    );
    if let Some(ref eff) = sanitized_effort {
        set_thread_effort_option(&mut child, eff);
    } else {
        child["effort"] = Value::Null;
        child["providerOptions"] = json!([]);
    }

    let mut fork_digest: Option<String> = None;
    if let Some(src_tid) = fork_source_thread_id.or_else(|| {
        if fork_source.is_some_and(|s| s.eq_ignore_ascii_case("coordinator")) {
            Some(coord_thread_id)
        } else {
            None
        }
    }) {
        if let Ok(all) = threads().lock() {
            if let Some(src) = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(src_tid))
            {
                if let Some(items) = src.get("items").and_then(Value::as_array) {
                    child["items"] = Value::Array(items.clone());
                    fork_digest = build_fork_context_digest(items);
                }
            }
        }
    }

    let base_cwd = coord_cwd
        .or_else(|| fallback_cwd.map(str::to_string))
        .filter(|s| !s.trim().is_empty());
    let mut final_cwd = base_cwd.clone();
    let mut worktree_path: Option<String> = None;
    let mut workspace_backend = crate::workspace_backend::WorkspaceBackendKind::NativeGit;
    let mut workspace_tx_id: Option<String> = None;
    if workspace_mode == "share" || workspace_mode == "branch" {
        let base_str = base_cwd.ok_or(DispatchError::PathRejected)?;
        let base_path = PathBuf::from(&base_str);
        let repo_root = resolve_git_repo_root(&base_path).unwrap_or(base_path);
        let provisioned = crate::workspace_backend::active_backend()
            .provision(
                &repo_root,
                crate::workspace_backend::ProvisionScope::Subagent {
                    mode: workspace_mode.to_string(),
                    short_id: short_id.clone(),
                    agent_id: format!("swarm-{name}"),
                    intent: format!("Swarm worker @{name}"),
                    role: role_label.map(str::to_string),
                    scope_dirs: Vec::new(),
                },
            )
            .map_err(|_| DispatchError::PathRejected)?;
        let wt_str = provisioned.worktree_path.to_string_lossy().to_string();
        child["worktreePath"] = json!(wt_str);
        child["workingDirectory"] = json!(wt_str);
        child["workspaceBackend"] = json!(provisioned.backend.as_str());
        if let Some(ref tx_id) = provisioned.tx_id {
            child["workspaceTxId"] = json!(tx_id);
        }
        if !provisioned.env.is_empty() {
            child["workspaceEnv"] = json!(provisioned.env);
        }
        workspace_backend = provisioned.backend;
        workspace_tx_id = provisioned.tx_id;
        worktree_path = Some(wt_str.clone());
        final_cwd = Some(wt_str);
    } else if let Some(ref dir) = final_cwd {
        child["workingDirectory"] = json!(dir);
    }

    let final_model = child.get("model").and_then(Value::as_str).map(str::to_string);
    let _ = final_cwd;
    Ok(PreparedSwarmWorker {
        child_id,
        child_thread: child,
        provider,
        model: final_model,
        effort: sanitized_effort,
        worktree_path,
        workspace_mode: workspace_mode.to_string(),
        workspace_backend,
        workspace_tx_id,
        daemon_tier,
        fork_digest,
    })
}

pub(super) fn maybe_wake_idle_coordinator(
    coord_tid: &str,
    cwd: Option<&str>,
    launcher: Option<SwarmTurnLauncher<'_>>,
) {
    #[cfg(test)]
    if launcher.is_none() {
        return;
    }

    let channel = wait_channel_for(coord_tid);
    if crate::chat::kill_registry::is_thread_killed(coord_tid) || is_coordinator_busy(coord_tid) {
        return;
    }

    let wake_plan: Option<(u64, u64, String)> = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        if channel.active_coordinator_waiters.load(Ordering::SeqCst) > 0 {
            return;
        }
        let (mut state, path) = load_swarm_state(coord_tid, cwd);
        let unread: Vec<SwarmBoardPost> = state
            .posts
            .iter()
            .filter(|p| p.seq > state.last_coordinator_wake_seq && coordinator_matches_post(p))
            .cloned()
            .collect();
        if unread.is_empty() {
            None
        } else {
            let latest_coord_assignment_seq = state
                .posts
                .iter()
                .filter(|p| p.author.eq_ignore_ascii_case("coordinator") && !p.mentions.is_empty())
                .map(|p| p.seq)
                .max()
                .unwrap_or(0);
            let coord_posted_done = state.posts.iter().any(|p| {
                p.author.eq_ignore_ascii_case("coordinator")
                    && p.seq >= latest_coord_assignment_seq
                    && p.text.to_ascii_lowercase().contains("[done]")
            });
            let any_working = state.members.iter().any(|m| m.state == "working");
            let all_killed = !state.members.is_empty()
                && state.members.iter().all(|m| m.state == "killed");
            if (coord_posted_done && !any_working) || all_killed {
                let max_seq = unread
                    .iter()
                    .map(|p| p.seq)
                    .max()
                    .unwrap_or(state.last_coordinator_wake_seq);
                if max_seq > state.last_coordinator_wake_seq {
                    state.last_coordinator_wake_seq = max_seq;
                    save_and_broadcast_swarm(coord_tid, &path, &mut state);
                }
                None
            } else {
                let prev_seq = state.last_coordinator_wake_seq;
                let max_seq = unread
                    .iter()
                    .map(|p| p.seq)
                    .max()
                    .unwrap_or(prev_seq);
                let next_seq = prev_seq.max(max_seq);
                state.last_coordinator_wake_seq = next_seq;
                let prompt = build_coordinator_wakeup_prompt(&state, &unread);
                save_and_broadcast_swarm(coord_tid, &path, &mut state);
                Some((prev_seq, next_seq, prompt))
            }
        }
    };

    if let Some((prev_seq, next_seq, prompt)) = wake_plan {
        if invoke_launcher(launcher, coord_tid, &prompt).is_err() {
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (mut state, path) = load_swarm_state(coord_tid, cwd);
            if state.last_coordinator_wake_seq == next_seq {
                state.last_coordinator_wake_seq = prev_seq;
                save_and_broadcast_swarm(coord_tid, &path, &mut state);
            }
        }
    }
}

pub fn on_worker_turn_settled_with_launcher(
    child_thread_id: &str,
    ok: bool,
    launcher: Option<SwarmTurnLauncher<'_>>,
) {
    let settings = crate::subagent_settings::get_subagent_settings();
    on_worker_turn_settled_with_settings(child_thread_id, ok, launcher, &settings);
}

pub(super) fn on_worker_turn_settled_with_settings(
    child_thread_id: &str,
    ok: bool,
    launcher: Option<SwarmTurnLauncher<'_>>,
    settings: &crate::subagent_settings::SubagentSettings,
) {
    let (swarm_ref, owns_swarm) = threads()
        .lock()
        .ok()
        .map(|all| {
            let Some(thread) = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))
            else {
                return (None, false);
            };
            if let (Some(parent), Some(member)) = (
                thread.get("swarmParentThreadId").and_then(Value::as_str),
                thread.get("swarmMemberName").and_then(Value::as_str),
            ) {
                return (Some((parent.to_string(), member.to_string())), false);
            }
            let owns = thread.get("swarmState").is_some() || thread.get("swarmId").is_some();
            (None, owns)
        })
        .unwrap_or((None, false));

    let Some((coord_tid, member_name)) = swarm_ref else {
        if owns_swarm {
            maybe_wake_idle_coordinator(child_thread_id, None, launcher);
        }
        return;
    };

    // Refresh KiteSpace touched_files, public_deltas, and heartbeat before waking peers/coordinator.
    crate::workspace_backend::try_auto_sync_peer_for_thread(child_thread_id);

    let mut settle_telemetry: Option<crate::chat::swarm::telemetry::SwarmWorkerTelemetryEvent> =
        None;
    let mut failover_sync_child = false;
    let follow_up: Option<(String, String)> = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (mut state, path) = load_swarm_state(&coord_tid, None);
        let Some(idx) = state
            .members
            .iter()
            .position(|m| m.name.eq_ignore_ascii_case(&member_name))
        else {
            return;
        };
        if state.members[idx].state == "killed" {
            return;
        }
        let prev_state = state.members[idx].state.clone();
        let turn_started_at = state.members[idx].last_active_unix_ms;
        let unread_matching: Vec<SwarmBoardPost> = if ok && state.members[idx].pending_wake {
            state
                .posts
                .iter()
                .filter(|p| {
                    p.seq > state.members[idx].last_read_seq
                        && member_matches_post(&state.members[idx], p)
                })
                .cloned()
                .collect()
        } else {
            Vec::new()
        };

        let mut next_turn = None;
        let now = now_ms();
        state.members[idx].pending_wake = false;
        state.members[idx].last_active_unix_ms = Some(now);
        if !unread_matching.is_empty() {
            let max_seq = unread_matching
                .iter()
                .map(|p| p.seq)
                .max()
                .unwrap_or(state.members[idx].last_read_seq);
            state.members[idx].last_read_seq = max_seq;
            state.members[idx].state = "working".to_string();
            state.members[idx].failure_message = None;
            state.members[idx].failure_kind = None;
            let wake_prompt =
                build_worker_wakeup_prompt(&state.title, &state.members[idx], &unread_matching);
            next_turn = Some((child_thread_id.to_string(), wake_prompt));
        } else {
            let mut resolved_failure_kind: Option<String> = None;
            if ok {
                state.members[idx].state = "waiting".to_string();
                state.members[idx].failure_message = None;
                state.members[idx].failure_kind = None;
            } else {
                let child_failure = threads().lock().ok().and_then(|all| {
                    all.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))
                        .and_then(|t| t.pointer("/turnFailure/message").and_then(Value::as_str))
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });
                let err_msg = child_failure.unwrap_or_else(|| "Worker turn failed".to_string());
                let kind = classify_failure_kind(&err_msg).to_string();
                resolved_failure_kind = Some(kind.clone());
                state.members[idx].state = "stopped".to_string();
                state.members[idx].failure_kind = Some(kind);
                state.members[idx].failure_message = Some(err_msg.clone());
                if state.members[idx].current_activity.is_none() {
                    state.members[idx].current_activity = Some(err_msg);
                }
            }

            let settle_outcome = if ok {
                "done".to_string()
            } else {
                resolved_failure_kind
                    .clone()
                    .unwrap_or_else(|| "error".to_string())
            };
            let duration_ms = state.members[idx]
                .spawned_at_unix_ms
                .or(turn_started_at)
                .map(|start| now.saturating_sub(start));
            let m_snap = &state.members[idx];
            settle_telemetry = Some(crate::chat::swarm::telemetry::SwarmWorkerTelemetryEvent {
                event: "settle".to_string(),
                ts_unix_ms: now,
                swarm_id: state.swarm_id.clone(),
                swarm_title: state.title.clone(),
                worker_name: m_snap.name.clone(),
                requested_role: Some(m_snap.role.clone()),
                resolved_role: m_snap
                    .role_source
                    .as_deref()
                    .filter(|s| matches!(*s, "builtin" | "custom_file" | "agent_profile"))
                    .map(|_| m_snap.role.clone()),
                role_source: m_snap
                    .role_source
                    .clone()
                    .unwrap_or_else(|| "none".to_string()),
                pack_archetype: m_snap.pack_archetype.clone(),
                system_role: m_snap.system_role.clone(),
                provider: m_snap.provider.clone(),
                model: m_snap.model.clone(),
                effort: m_snap.effort.clone(),
                daemon_tier: m_snap.daemon_tier.clone(),
                workspace_mode: m_snap.workspace_mode.clone(),
                brief_keywords: m_snap
                    .brief
                    .as_deref()
                    .map(|b| crate::chat::swarm::telemetry::extract_brief_keywords(b, 8))
                    .unwrap_or_default(),
                brief_excerpt: None,
                duration_ms,
                outcome: Some(settle_outcome),
            });

            // Bounded 1x quota auto-failover when another enabled model exists in SubagentSettings.stack.
            if !ok
                && resolved_failure_kind.as_deref() == Some("quota")
                && state.members[idx].auto_failover_count == 0
            {
                let cur_provider = state.members[idx].provider.as_deref().unwrap_or("");
                let cur_model = state.members[idx].model.as_deref().unwrap_or("");
                let cur_canon = crate::chat::models::canonical_thread_provider_id(cur_provider)
                    .unwrap_or(cur_provider);
                if let Some(alt) = settings.stack.iter().find(|entry| {
                    if !entry.enabled || entry.model.trim().is_empty() {
                        return false;
                    }
                    let alt_canon =
                        crate::chat::models::canonical_thread_provider_id(&entry.provider)
                            .unwrap_or(entry.provider.as_str());
                    !(alt_canon.eq_ignore_ascii_case(cur_canon)
                        && entry.model.trim().eq_ignore_ascii_case(cur_model.trim()))
                }) {
                    let alt_provider =
                        crate::chat::models::canonical_thread_provider_id(&alt.provider)
                            .unwrap_or(alt.provider.as_str())
                            .to_string();
                    let alt_model = alt.model.trim().to_string();
                    let prev_provider = state.members[idx].provider.clone();
                    state.members[idx].auto_failover_count = 1;
                    state.members[idx].provider = Some(alt_provider.clone());
                    state.members[idx].model = Some(alt_model.clone());
                    if let Some(ref eff) = alt.effort {
                        state.members[idx].effort = Some(eff.clone());
                    }
                    state.members[idx].failure_message = None;
                    state.members[idx].failure_kind = None;
                    state.members[idx].state = "working".to_string();
                    state.members[idx].current_activity =
                        Some(format!("Auto-failover to {alt_provider}/{alt_model}"));
                    if let Ok(mut all) = threads().lock() {
                        if let Some(child) = all.iter_mut().find(|t| {
                            t.get("id").and_then(Value::as_str) == Some(child_thread_id)
                        }) {
                            if prev_provider.as_deref() != Some(alt_provider.as_str()) {
                                child["providerSessionId"] = Value::Null;
                            }
                            child["provider"] = json!(alt_provider);
                            child["model"] = json!(alt_model);
                            if let Some(ref eff) = alt.effort {
                                set_thread_effort_option(child, eff);
                            }
                            touch(child);
                            failover_sync_child = true;
                        }
                    }
                    let notice = format!(
                        "[failover] Auto-switched @{member_name} -> {alt_provider}/{alt_model} after quota exhaustion."
                    );
                    let seq = next_seq(&state);
                    state.posts.push(SwarmBoardPost {
                        seq,
                        author: "coordinator".to_string(),
                        channel: "main".to_string(),
                        mentions: extract_mentions(&notice),
                        text: notice,
                        created_at_unix_ms: now,
                    });
                    let resume_prompt = format!(
                        "[Swarm Quota Auto-Failover Resume] Your model was automatically switched to {alt_model} ({alt_provider}) after quota exhaustion. Keep your existing context, resume your assigned work on Swarm `{}`, and report back via MCP `kite_swarm` (`action: \"post\"`, `message: \"@coordinator [done] ...\"`).",
                        state.swarm_id
                    );
                    next_turn = Some((child_thread_id.to_string(), resume_prompt));
                }
            }

            if next_turn.is_none() {
                let has_unread_coord = state
                    .posts
                    .iter()
                    .any(|p| p.seq > state.last_coordinator_wake_seq && coordinator_matches_post(p));
                let worker_last_posted = state.members[idx].last_posted_seq;
                let worker_already_posted_coord = state.posts.iter().any(|p| {
                    p.author.eq_ignore_ascii_case(&member_name)
                        && coordinator_matches_post(p)
                        && (p.seq >= state.members[idx].last_read_seq
                            || (worker_last_posted > 0
                                && p.seq == worker_last_posted
                                && p.created_at_unix_ms >= turn_started_at.unwrap_or(0)))
                });
                let other_working = state
                    .members
                    .iter()
                    .enumerate()
                    .any(|(i, m)| i != idx && m.state == "working");
                // Post a synthetic blocker/completion notice if a worker stopped unexpectedly or the last active worker settled without posting.
                if !has_unread_coord
                    && !worker_already_posted_coord
                    && prev_state == "working"
                    && (!ok || !other_working)
                {
                    let note = if ok {
                        format!(
                            "@coordinator [done] All active workers settled (last settled: @{member_name})."
                        )
                    } else {
                        format!(
                            "@coordinator [blocked] Worker @{member_name} stopped without posting to the board."
                        )
                    };
                    let seq = next_seq(&state);
                    state.posts.push(SwarmBoardPost {
                        seq,
                        author: member_name.clone(),
                        channel: "main".to_string(),
                        mentions: extract_mentions(&note),
                        text: note,
                        created_at_unix_ms: now_ms(),
                    });
                }
            }
        }
        save_and_broadcast_swarm(&coord_tid, &path, &mut state);
        next_turn
    };

    if failover_sync_child {
        crate::chat::subagents::sync_child_thread_to_parent(child_thread_id);
    }
    if let Some(ev) = settle_telemetry {
        let base_dir = resolve_base_dir(&coord_tid, None);
        crate::chat::swarm::telemetry::record_swarm_worker_event(base_dir.as_deref(), &ev);
    }

    if let Some((cid, mut prompt)) = follow_up {
        let base_dir = resolve_base_dir(&coord_tid, None);
        crate::workspace_backend::append_ambient_peer_radar_for_thread(
            &mut prompt,
            &cid,
            base_dir.as_deref(),
        );
        if let Err(err) = invoke_launcher(launcher, &cid, &prompt) {
            if let Ok(mut all) = threads().lock() {
                if let Some(child) = all
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(cid.as_str()))
                {
                    child["status"] = json!("error");
                    crate::chat::threads::touch(child);
                }
            }
            crate::chat::subagents::sync_child_thread_to_parent(&cid);
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (mut state, path) = load_swarm_state(&coord_tid, None);
            if let Some(m) = state
                .members
                .iter_mut()
                .find(|m| m.name.eq_ignore_ascii_case(&member_name))
            {
                m.state = "stopped".to_string();
                m.current_activity = Some(err.clone());
                m.failure_kind = Some(classify_failure_kind(&err).to_string());
                m.failure_message = Some(err);
                m.last_active_unix_ms = Some(now_ms());
            }
            save_and_broadcast_swarm(&coord_tid, &path, &mut state);
        }
    } else {
        maybe_wake_idle_coordinator(&coord_tid, None, launcher);
    }
}

pub fn on_worker_turn_settled(child_thread_id: &str, ok: bool) {
    on_worker_turn_settled_with_launcher(child_thread_id, ok, None);
}
