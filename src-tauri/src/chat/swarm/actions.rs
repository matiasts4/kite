use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::sync::Notify;

use super::*;
use crate::acp::extract_mentions;
use crate::chat::models::{default_mode, provider_ok};
use crate::chat::subagents::{
    emit_swarm_event, provision_subagent_worktree, register_swarm_worker_subagent_run,
    remembered_provider_defaults, resolve_git_repo_root, set_thread_effort_option,
    try_remove_clean_worktree, try_remove_clean_worktree_path, SwarmBoardPost, SwarmChannel,
    SwarmMember, SwarmState,
};
use crate::chat::threads::blank_thread;
use crate::chat::threads::touch;
use crate::chat::utils::now_ms;
use crate::dispatch::cli::{SwarmChannelAction, SwarmCommand};
use crate::dispatch::types::DispatchError;
use crate::persist::{persist, roaming_app_dir, threads, workspace_path};

fn normalize_member_channels(channels: &[String]) -> Vec<String> {
    let mut member_channels: Vec<String> = Vec::new();
    for ch in channels {
        let norm = ch.trim().trim_start_matches('#').to_ascii_lowercase();
        if !norm.is_empty() && !member_channels.contains(&norm) {
            member_channels.push(norm);
        }
    }
    if !member_channels.iter().any(|c| c == "main") {
        member_channels.push("main".to_string());
    }
    member_channels
}

fn launch_pending_turns(
    coord_tid: &str,
    cwd: Option<&str>,
    launcher: Option<SwarmTurnLauncher<'_>>,
    pending_launches: Vec<(String, String, String)>,
) {
    for (member_name, child_id, prompt) in pending_launches {
        let already_killed = {
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (state, _) = load_swarm_state(coord_tid, cwd);
            state
                .members
                .iter()
                .find(|m| m.name.eq_ignore_ascii_case(&member_name))
                .is_some_and(|m| m.state.eq_ignore_ascii_case("killed"))
        };
        if already_killed {
            continue;
        }
        if let Err(err) = invoke_launcher(launcher, &child_id, &prompt) {
            if let Ok(mut all) = threads().lock() {
                if let Some(child) = all
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(child_id.as_str()))
                {
                    child["status"] = json!("error");
                    crate::chat::threads::touch(child);
                }
            }
            crate::chat::subagents::sync_child_thread_to_parent(&child_id);
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (mut state, path) = load_swarm_state(coord_tid, cwd);
            if let Some(m) = state
                .members
                .iter_mut()
                .find(|m| m.name.eq_ignore_ascii_case(&member_name))
            {
                if !m.state.eq_ignore_ascii_case("killed") {
                    m.state = "stopped".to_string();
                    m.current_activity = Some(err.clone());
                    m.failure_kind = Some(classify_failure_kind(&err).to_string());
                    m.failure_message = Some(err);
                    m.last_active_unix_ms = Some(now_ms());
                }
            }
            save_and_broadcast_swarm(coord_tid, &path, &mut state);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_swarm_add(
    coord_tid: &str,
    caller_name: &str,
    cwd: Option<&str>,
    launcher: Option<SwarmTurnLauncher<'_>>,
    name: &str,
    provider: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    workspace: Option<&str>,
    channels: &[String],
    fork: Option<&str>,
    role: Option<&str>,
    brief: &str,
    count: Option<usize>,
    tasks: &[String],
    system_role: Option<&str>,
) -> Result<String, DispatchError> {
    if let Some(n) = count {
        if !(1..=16).contains(&n) {
            return Err(DispatchError::BadArgs);
        }
    }
    if let Some(sr) = system_role {
        let norm = sr.trim().to_ascii_lowercase();
        if !matches!(norm.as_str(), "worker" | "narrator" | "monitor") {
            return Err(DispatchError::BadArgs);
        }
    }
    if tasks.len() > 16 {
        return Err(DispatchError::BadArgs);
    }
    if !tasks.is_empty() && count.is_some_and(|n| n > 1 && n != tasks.len()) {
        return Err(DispatchError::BadArgs);
    }

    let base_name = name.trim();
    let base_brief = brief.trim();
    let targets: Vec<(String, String)> = if !tasks.is_empty() {
        let total = tasks.len();
        tasks
            .iter()
            .enumerate()
            .map(|(idx, slice)| {
                let s = slice.trim();
                let worker_name = format!("{base_name}-{}", idx + 1);
                let worker_brief = if base_brief.is_empty() {
                    format!("Assigned slice ({}/{}): {s}", idx + 1, total)
                } else {
                    format!("{base_brief}\n\nAssigned slice ({}/{}): {s}", idx + 1, total)
                };
                (worker_name, worker_brief)
            })
            .collect()
    } else if count.is_some_and(|n| n > 1) {
        if base_brief.is_empty() {
            return Err(DispatchError::BadArgs);
        }
        let n = count.unwrap();
        (1..=n)
            .map(|idx| (format!("{base_name}-{idx}"), base_brief.to_string()))
            .collect()
    } else {
        if base_brief.is_empty() {
            return Err(DispatchError::BadArgs);
        }
        vec![(base_name.to_string(), base_brief.to_string())]
    };

    for (idx, (worker_name, worker_brief)) in targets.iter().enumerate() {
        if !valid_worker_name(worker_name) || worker_brief.trim().is_empty() {
            return Err(DispatchError::BadArgs);
        }
        if targets
            .iter()
            .skip(idx + 1)
            .any(|(other, _)| other.eq_ignore_ascii_case(worker_name))
        {
            return Err(DispatchError::NameTaken);
        }
    }

    let cfg_dir = if cfg!(test) {
        None
    } else {
        Some(crate::persist::roaming_app_dir())
    };
    let resolved_target = role.and_then(|role_name| {
        crate::dispatch::role::resolve_role_target(
            cfg_dir.as_deref(),
            cwd.map(std::path::Path::new),
            role_name,
        )
    });
    let (
        role_provider,
        role_model,
        role_effort,
        role_workspace,
        role_mode,
        role_agent_id,
        role_label_owned,
        role_body_owned,
    ) = match resolved_target {
        Some(crate::dispatch::role::ResolvedRoleTarget::AgentProfile(ap)) => (
            ap.provider,
            ap.model,
            ap.effort,
            None,
            ap.mode,
            Some(ap.agent_id),
            Some(ap.display_name),
            None,
        ),
        Some(crate::dispatch::role::ResolvedRoleTarget::MarkdownRole(rf)) => {
            let rp = rf
                .provider
                .as_deref()
                .and_then(crate::chat::models::canonical_thread_provider_id)
                .or_else(|| crate::chat::models::canonical_thread_provider_id(&rf.command))
                .map(str::to_string);
            let body = Some(rf.body.trim().to_string()).filter(|b| !b.is_empty());
            (
                rp,
                rf.model,
                rf.effort,
                rf.workspace,
                None,
                None,
                role.map(str::to_string),
                body,
            )
        }
        None => (None, None, None, None, None, None, role.map(str::to_string), None),
    };
    let eff_provider_owned = provider.map(str::to_string).or(role_provider);
    let eff_model_owned = model.map(str::to_string).or(role_model);
    let eff_effort_owned = effort.map(str::to_string).or(role_effort);
    let eff_workspace_owned = workspace.map(str::to_string).or(role_workspace);

    let member_channels = normalize_member_channels(channels);
    let primary_channel = member_channels[0].clone();
    let ws_mode = eff_workspace_owned.as_deref().unwrap_or("inherit");

    // Lock 1: pre-check roster/channels without doing CLI discovery or git worktree I/O.
    let (swarm_id, fork_source_thread_id) = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (state, _) = load_swarm_state(coord_tid, cwd);
        for (worker_name, _) in &targets {
            if state
                .members
                .iter()
                .any(|m| m.name.eq_ignore_ascii_case(worker_name) && m.child_thread_id.is_some())
            {
                return Err(DispatchError::NameTaken);
            }
        }
        for ch in &member_channels {
            if state.channels.iter().any(|c| c.name == *ch && c.archived) {
                return Err(DispatchError::DestinationGone);
            }
        }
        let fork_source_thread_id = match fork {
            Some(src) if src.eq_ignore_ascii_case("coordinator") => Some(coord_tid.to_string()),
            Some(src) => Some(
                state
                    .members
                    .iter()
                    .find(|m| m.name.eq_ignore_ascii_case(src))
                    .and_then(|m| m.child_thread_id.clone())
                    .ok_or(DispatchError::UnknownAddress)?,
            ),
            None => None,
        };
        (state.swarm_id, fork_source_thread_id)
    };

    // Unlocked preparation: model validation + worktree creation happen without holding swarm_state_lock.
    let mut prepared_batch: Vec<(String, String, PreparedSwarmWorker)> =
        Vec::with_capacity(targets.len());
    for (worker_name, worker_brief) in &targets {
        match prepare_swarm_member_thread(
            coord_tid,
            &swarm_id,
            worker_name,
            eff_provider_owned.as_deref(),
            eff_model_owned.as_deref(),
            eff_effort_owned.as_deref(),
            role_mode.as_deref(),
            role_agent_id.as_deref(),
            ws_mode,
            role_label_owned.as_deref(),
            fork,
            fork_source_thread_id.as_deref(),
            cwd,
        ) {
            Ok(prep) => prepared_batch.push((worker_name.clone(), worker_brief.clone(), prep)),
            Err(err) => {
                for (_, _, prior) in prepared_batch {
                    if let Some(ref wt) = prior.worktree_path {
                        try_remove_clean_worktree_path(wt, &prior.workspace_mode);
                    }
                }
                return Err(err);
            }
        }
    }

    let cleanup_targets: Vec<(Option<String>, String)> = prepared_batch
        .iter()
        .map(|(_, _, p)| (p.worktree_path.clone(), p.workspace_mode.clone()))
        .collect();
    let mut pending_launches: Vec<(String, String, String)> = Vec::new();
    let mut rollback_worktree = false;
    let commit_res = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (mut state, path) = load_swarm_state(coord_tid, cwd);
        let name_taken = targets.iter().any(|(worker_name, _)| {
            state
                .members
                .iter()
                .any(|m| m.name.eq_ignore_ascii_case(worker_name) && m.child_thread_id.is_some())
        });
        if name_taken {
            rollback_worktree = true;
            Err(DispatchError::NameTaken)
        } else {
            let mut ch_err = None;
            for ch in &member_channels {
                if let Err(err) = ensure_channel(&mut state, ch) {
                    ch_err = Some(err);
                    break;
                }
            }
            if let Some(err) = ch_err {
                rollback_worktree = true;
                Err(err)
            } else {
                state.engine.get_or_insert_with(|| "kite".to_string());
                let now = now_ms();
                let mut added_summaries = Vec::with_capacity(prepared_batch.len());
                for (worker_name, worker_brief, prepared) in prepared_batch {
                    let PreparedSwarmWorker {
                        child_id,
                        child_thread,
                        provider: resolved_provider,
                        model: resolved_model,
                        worktree_path: _,
                        workspace_mode: _,
                    } = prepared;

                    if let Ok(mut all) = threads().lock() {
                        all.push(child_thread);
                    }

                    let seq = next_seq(&state);
                    let post_text = format!("@{worker_name} {worker_brief}");
                    let post = SwarmBoardPost {
                        seq,
                        author: caller_name.to_string(),
                        channel: primary_channel.clone(),
                        text: post_text.clone(),
                        mentions: extract_mentions(&post_text),
                        created_at_unix_ms: now,
                    };
                    state.posts.push(post.clone());

                    let resolved_system_role = infer_system_role(&worker_name, system_role);
                    let member_role = role
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("{resolved_provider} {resolved_system_role}"));
                    let member = SwarmMember {
                        name: worker_name.clone(),
                        role: member_role.clone(),
                        system_role: Some(resolved_system_role),
                        provider: Some(resolved_provider.clone()),
                        model: resolved_model.clone(),
                        effort: eff_effort_owned.clone(),
                        workspace_mode: Some(ws_mode.to_string()),
                        state: "working".to_string(),
                        current_activity: None,
                        channels: member_channels.clone(),
                        subagent_id: Some(child_id.clone()),
                        child_thread_id: Some(child_id.clone()),
                        brief: Some(worker_brief.clone()),
                        last_read_seq: seq,
                        pending_wake: false,
                        last_active_unix_ms: Some(now),
                        failure_message: None,
                        failure_kind: None,
                    };
                    state.members.retain(|m| {
                        !(m.name.eq_ignore_ascii_case(&worker_name) && m.child_thread_id.is_none())
                    });
                    let role_pair = role.zip(role_body_owned.as_deref());
                    let prompt = build_worker_initial_prompt(&state, &member, &post, role_pair);
                    state.members.push(member);
                    register_swarm_worker_subagent_run(
                        coord_tid,
                        &child_id,
                        &worker_name,
                        &member_role,
                        &resolved_provider,
                        resolved_model.as_deref(),
                        Some(ws_mode),
                        &worker_brief,
                    );
                    pending_launches.push((worker_name.clone(), child_id.clone(), prompt));
                    added_summaries.push(format!(
                        "added @{worker_name} (thread:{child_id}, provider={resolved_provider}, model={}, seq=#{seq})",
                        resolved_model.as_deref().unwrap_or("default"),
                    ));
                }
                save_and_broadcast_swarm(coord_tid, &path, &mut state);
                Ok(added_summaries.join("\n"))
            }
        }
    };

    if rollback_worktree {
        for (wt_opt, ws_mode) in cleanup_targets {
            if let Some(ref wt) = wt_opt {
                try_remove_clean_worktree_path(wt, &ws_mode);
            }
        }
    }
    match commit_res {
        Ok(msg) => {
            launch_pending_turns(coord_tid, cwd, launcher, pending_launches);
            Ok(msg)
        }
        Err(err) => Err(err),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_swarm_model_with_settings(
    coord_tid: &str,
    cwd: Option<&str>,
    launcher: Option<SwarmTurnLauncher<'_>>,
    name: &str,
    provider: Option<&str>,
    model: &str,
    effort: Option<&str>,
    override_stack: bool,
    settings: &crate::subagent_settings::SubagentSettings,
) -> Result<String, DispatchError> {
    if name.eq_ignore_ascii_case("coordinator") {
        let canon_new = provider
            .map(|p| {
                crate::chat::models::canonical_thread_provider_id(p)
                    .map(str::to_string)
                    .ok_or(DispatchError::BadArgs)
            })
            .transpose()?;
        let eff_provider = if let Some(ref p) = canon_new {
            Some(p.clone())
        } else {
            threads().lock().ok().and_then(|all| {
                all.iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(coord_tid))
                    .and_then(|t| t.get("provider").and_then(Value::as_str))
                    .map(str::to_string)
            })
        };
        crate::subagent_settings::check_stack_policy(
            settings,
            eff_provider.as_deref(),
            Some(model),
            override_stack,
        )
        .map_err(|_| DispatchError::BadArgs)?;
        if let Some(ref eff_p) = eff_provider {
            crate::chat::models::validate_provider_model_selection(eff_p, model)
                .map_err(|_| DispatchError::BadArgs)?;
        }
        if let Ok(mut all) = threads().lock() {
            if let Some(coord) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(coord_tid))
            {
                let prev_provider = coord
                    .get("provider")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if let Some(ref p) = canon_new {
                    if prev_provider.as_deref() != Some(p.as_str()) {
                        coord["providerSessionId"] = Value::Null;
                    }
                    coord["provider"] = json!(p);
                }
                coord["model"] = json!(model);
                if let Some(eff) = effort {
                    set_thread_effort_option(coord, eff);
                }
                touch(coord);
            }
        }
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (mut state, path) = load_swarm_state(coord_tid, cwd);
        state.engine.get_or_insert_with(|| "kite".to_string());
        state.coordinator_model = Some(model.to_string());
        save_and_broadcast_swarm(coord_tid, &path, &mut state);
        return Ok(format!("switched coordinator -> model={model}"));
    }

    let canon_new_provider = provider
        .map(|p| {
            crate::chat::models::canonical_thread_provider_id(p)
                .map(str::to_string)
                .ok_or(DispatchError::BadArgs)
        })
        .transpose()?;

    // Lock 1: verify member readiness and resolve effective provider.
    let effective_provider = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (state, _) = load_swarm_state(coord_tid, cwd);
        let member = state
            .members
            .iter()
            .find(|m| m.name.eq_ignore_ascii_case(name))
            .ok_or(DispatchError::UnknownAddress)?;
        if member.state == "killed" {
            return Err(DispatchError::DestinationGone);
        }
        if member.state == "working" {
            return Err(DispatchError::NotReady);
        }
        canon_new_provider.clone().or_else(|| member.provider.clone())
    };

    // Unlocked check: stack policy and CLI model discovery run without holding swarm_state_lock.
    crate::subagent_settings::check_stack_policy(
        settings,
        effective_provider.as_deref(),
        Some(model),
        override_stack,
    )
    .map_err(|_| DispatchError::BadArgs)?;
    if let Some(ref eff_p) = effective_provider {
        crate::chat::models::validate_provider_model_selection(eff_p, model)
            .map_err(|_| DispatchError::BadArgs)?;
    }

    let mut pending_launches: Vec<(String, String, String)> = Vec::new();
    let (result_text, child_to_sync) = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (mut state, path) = load_swarm_state(coord_tid, cwd);
        let idx = state
            .members
            .iter()
            .position(|m| m.name.eq_ignore_ascii_case(name))
            .ok_or(DispatchError::UnknownAddress)?;
        if state.members[idx].state == "killed" {
            return Err(DispatchError::DestinationGone);
        }
        if state.members[idx].state == "working" {
            return Err(DispatchError::NotReady);
        }
        let prev_provider = state.members[idx].provider.clone();
        let prev_state = state.members[idx].state.clone();
        state.engine.get_or_insert_with(|| "kite".to_string());
        if let Some(ref p) = canon_new_provider {
            state.members[idx].provider = Some(p.clone());
        }
        state.members[idx].model = Some(model.to_string());
        if effort.is_some() {
            state.members[idx].effort = effort.map(str::to_string);
        }
        state.members[idx].failure_message = None;
        state.members[idx].failure_kind = None;
        let child_tid = state.members[idx].child_thread_id.clone();
        let new_provider = state.members[idx].provider.clone();

        if let Some(ref cid) = child_tid {
            if let Ok(mut all) = threads().lock() {
                if let Some(child) = all
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(cid.as_str()))
                {
                    if let Some(ref p) = new_provider {
                        if prev_provider.as_deref() != Some(p.as_str()) {
                            child["providerSessionId"] = Value::Null;
                        }
                        child["provider"] = json!(p);
                    }
                    child["model"] = json!(model);
                    if let Some(eff) = effort {
                        set_thread_effort_option(child, eff);
                    }
                    touch(child);
                }
            }
            if prev_state == "stopped" {
                let unread: Vec<SwarmBoardPost> = state
                    .posts
                    .iter()
                    .filter(|p| {
                        p.seq > state.members[idx].last_read_seq
                            && member_matches_post(&state.members[idx], p)
                    })
                    .cloned()
                    .collect();
                if let Some(max_seq) = unread.iter().map(|p| p.seq).max() {
                    state.members[idx].last_read_seq = max_seq;
                }
                state.members[idx].pending_wake = false;
                state.members[idx].state = "working".to_string();
                state.members[idx].last_active_unix_ms = Some(now_ms());
                let provider_label = new_provider.as_deref().unwrap_or("inherit");
                let unread_block = if unread.is_empty() {
                    String::new()
                } else {
                    let refs: Vec<&SwarmBoardPost> = unread.iter().collect();
                    format!("\n\nUnread Board Posts:\n{}", format_posts(&refs))
                };
                let resume_prompt = format!(
                    "[Swarm Failover Resume] Your model was switched to {model} ({provider_label}). Keep your existing conversation context, resume any incomplete work on Swarm `{}`, and post updates via `kite dispatch swarm post \"@coordinator ...\"`.{unread_block}",
                    state.swarm_id
                );
                pending_launches.push((
                    state.members[idx].name.clone(),
                    cid.clone(),
                    resume_prompt,
                ));
            }
        }
        save_and_broadcast_swarm(coord_tid, &path, &mut state);
        (
            format!(
                "switched @{name} -> provider={} model={model}{}",
                new_provider.as_deref().unwrap_or("inherit"),
                if prev_state == "stopped" { " (resumed)" } else { "" }
            ),
            child_tid,
        )
    };

    if let Some(ref cid) = child_to_sync {
        crate::chat::subagents::sync_child_thread_to_parent(cid);
    }
    launch_pending_turns(coord_tid, cwd, launcher, pending_launches);
    Ok(result_text)
}

pub fn execute_swarm_action(
    command: &SwarmCommand,
    from_address: &str,
    cwd: Option<&str>,
    launcher: Option<SwarmTurnLauncher<'_>>,
) -> Result<String, DispatchError> {
    let (coord_tid, caller_name) = resolve_caller_scope(from_address)?;

    if let SwarmCommand::Wait {
        since,
        mentions_only,
        timeout_ms,
    } = command
    {
        return execute_swarm_wait(&coord_tid, &caller_name, *since, *mentions_only, *timeout_ms);
    }
    if let SwarmCommand::Add {
        name,
        provider,
        model,
        effort,
        workspace,
        channels,
        fork,
        role,
        override_stack: _,
        brief,
        count,
        tasks,
        system_role,
    } = command
    {
        return execute_swarm_add(
            &coord_tid,
            &caller_name,
            cwd,
            launcher,
            name,
            provider.as_deref(),
            model.as_deref(),
            effort.as_deref(),
            workspace.as_deref(),
            channels,
            fork.as_deref(),
            role.as_deref(),
            brief,
            *count,
            tasks,
            system_role.as_deref(),
        );
    }
    if let SwarmCommand::Model {
        name,
        provider,
        model,
        effort,
        override_stack,
    } = command
    {
        let settings = crate::subagent_settings::get_subagent_settings();
        return execute_swarm_model_with_settings(
            &coord_tid,
            cwd,
            launcher,
            name,
            provider.as_deref(),
            model,
            effort.as_deref(),
            *override_stack,
            &settings,
        );
    }

    let mut pending_launches: Vec<(String, String, String)> = Vec::new();
    let mut pending_kills: Vec<String> = Vec::new();
    let mut maybe_wake_coord = false;
    let result_text = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (mut state, path) = load_swarm_state(&coord_tid, cwd);

        match command {
            SwarmCommand::Title { title } => {
                state.engine.get_or_insert_with(|| "kite".to_string());
                state.title = title.trim().to_string();
                save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                Ok(format!("Swarm title set to \"{}\" ({})", state.title, state.swarm_id))
            }
            SwarmCommand::Post { channel, text } => {
                state.engine.get_or_insert_with(|| "kite".to_string());
                let target_channel = channel
                    .as_deref()
                    .map(|c| c.trim().trim_start_matches('#').to_ascii_lowercase())
                    .filter(|c| !c.is_empty())
                    .unwrap_or_else(|| "main".to_string());
                ensure_channel(&mut state, &target_channel)?;

                let now = now_ms();
                let seq = next_seq(&state);
                let mentions = extract_mentions(text);
                let post = SwarmBoardPost {
                    seq,
                    author: caller_name.clone(),
                    channel: target_channel.clone(),
                    text: text.clone(),
                    mentions,
                    created_at_unix_ms: now,
                };
                state.posts.push(post.clone());

                if caller_name != "coordinator" {
                    if let Some(poster) = state
                        .members
                        .iter_mut()
                        .find(|m| m.name.eq_ignore_ascii_case(&caller_name))
                    {
                        poster.last_active_unix_ms = Some(now);
                        poster.failure_message = None;
                        poster.failure_kind = None;
                    }
                }

                let swarm_title = state.title.clone();
                let mut woken = Vec::new();
                for member in &mut state.members {
                    if !member_matches_post(member, &post) {
                        continue;
                    }
                    if member.state == "working" {
                        member.pending_wake = true;
                    } else if matches!(member.state.as_str(), "waiting" | "stopped") {
                        let unread: Vec<SwarmBoardPost> = state
                            .posts
                            .iter()
                            .filter(|p| p.seq > member.last_read_seq)
                            .cloned()
                            .collect();
                        let wake_posts = if unread.is_empty() {
                            vec![post.clone()]
                        } else {
                            unread
                        };
                        member.last_read_seq = seq;
                        member.pending_wake = false;
                        member.state = "working".to_string();
                        member.last_active_unix_ms = Some(now);
                        member.failure_message = None;
                        member.failure_kind = None;
                        if let Some(ref cid) = member.child_thread_id {
                            let wake_prompt = build_worker_wakeup_prompt(&swarm_title, member, &wake_posts);
                            pending_launches.push((member.name.clone(), cid.clone(), wake_prompt));
                            woken.push(format!("@{}", member.name));
                        }
                    }
                }
                if coordinator_matches_post(&post) {
                    maybe_wake_coord = true;
                }
                save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                Ok(format!(
                    "posted #{seq} [#{target_channel}] woke=[{}]",
                    woken.join(",")
                ))
            }
            SwarmCommand::Read { since, channel } => {
                let ch_filter = channel
                    .as_deref()
                    .map(|c| c.trim().trim_start_matches('#').to_ascii_lowercase())
                    .filter(|c| !c.is_empty() && c != "*");
                let matching: Vec<&SwarmBoardPost> = state
                    .posts
                    .iter()
                    .filter(|p| {
                        p.seq > *since
                            && ch_filter
                                .as_ref()
                                .is_none_or(|ch| p.channel.eq_ignore_ascii_case(ch))
                    })
                    .collect();
                let formatted = format_posts(&matching);
                let max_matched = matching.iter().map(|p| p.seq).max();
                if ch_filter.is_none() {
                    if caller_name == "coordinator" {
                        if let Some(head) = max_matched.filter(|&h| h > state.last_coordinator_wake_seq) {
                            state.last_coordinator_wake_seq = head;
                            save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                        }
                    } else if let Some(head) =
                        max_matched.or_else(|| state.posts.iter().map(|p| p.seq).max())
                    {
                        if let Some(member) = state
                            .members
                            .iter_mut()
                            .find(|m| m.name.eq_ignore_ascii_case(&caller_name))
                        {
                            if head > member.last_read_seq {
                                member.last_read_seq = head;
                                member.last_active_unix_ms = Some(now_ms());
                                save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                            }
                        }
                    }
                }
                Ok(formatted)
            }
            SwarmCommand::Status => Ok(format_status(&state)),
            SwarmCommand::Kill { name } => {
                if name.eq_ignore_ascii_case("coordinator") || name.eq_ignore_ascii_case("all") {
                    return Err(DispatchError::BadArgs);
                }
                state.engine.get_or_insert_with(|| "kite".to_string());
                let idx = state
                    .members
                    .iter()
                    .position(|m| m.name.eq_ignore_ascii_case(name))
                    .ok_or(DispatchError::UnknownAddress)?;
                let child_tid = state.members[idx].child_thread_id.clone();
                state.members[idx].state = "killed".to_string();
                state.members[idx].pending_wake = false;
                save_and_broadcast_swarm(&coord_tid, &path, &mut state);

                if let Some(cid) = child_tid {
                    crate::chat::kill_registry::mark_thread_killed(&cid);
                    pending_kills.push(cid);
                }
                Ok(format!("killed @{name}"))
            }
            SwarmCommand::Channel {
                action,
                channel,
                topic,
                member,
            } => match action {
                SwarmChannelAction::List => {
                    let list = state
                        .channels
                        .iter()
                        .map(|c| {
                            format!(
                                "#{} archived={} topic={}",
                                c.name,
                                c.archived,
                                c.topic.as_deref().unwrap_or("-")
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    Ok(list)
                }
                SwarmChannelAction::Create => {
                    let ch = channel
                        .as_deref()
                        .map(|c| c.trim().trim_start_matches('#').to_ascii_lowercase())
                        .filter(|c| !c.is_empty())
                        .ok_or(DispatchError::BadArgs)?;
                    state.engine.get_or_insert_with(|| "kite".to_string());
                    if let Some(existing) = state.channels.iter_mut().find(|c| c.name == ch) {
                        existing.archived = false;
                        if topic.is_some() {
                            existing.topic = topic.clone();
                        }
                    } else {
                        state.channels.push(SwarmChannel {
                            name: ch.clone(),
                            topic: topic.clone(),
                            archived: false,
                        });
                    }
                    save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                    Ok(format!("channel #{ch} ready"))
                }
                SwarmChannelAction::Subscribe => {
                    let ch = channel
                        .as_deref()
                        .map(|c| c.trim().trim_start_matches('#').to_ascii_lowercase())
                        .filter(|c| !c.is_empty())
                        .ok_or(DispatchError::BadArgs)?;
                    state.engine.get_or_insert_with(|| "kite".to_string());
                    ensure_channel(&mut state, &ch)?;
                    let target_member = member
                        .clone()
                        .or_else(|| {
                            if caller_name != "coordinator" {
                                Some(caller_name.clone())
                            } else {
                                None
                            }
                        })
                        .ok_or(DispatchError::BadArgs)?;
                    let m = state
                        .members
                        .iter_mut()
                        .find(|m| m.name.eq_ignore_ascii_case(&target_member))
                        .ok_or(DispatchError::UnknownAddress)?;
                    if !m.channels.iter().any(|c| c.eq_ignore_ascii_case(&ch)) {
                        m.channels.push(ch.clone());
                    }
                    save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                    Ok(format!("@{target_member} subscribed to #{ch}"))
                }
                SwarmChannelAction::Unsubscribe => {
                    let ch = channel
                        .as_deref()
                        .map(|c| c.trim().trim_start_matches('#').to_ascii_lowercase())
                        .filter(|c| !c.is_empty())
                        .ok_or(DispatchError::BadArgs)?;
                    state.engine.get_or_insert_with(|| "kite".to_string());
                    let target_member = member
                        .clone()
                        .or_else(|| {
                            if caller_name != "coordinator" {
                                Some(caller_name.clone())
                            } else {
                                None
                            }
                        })
                        .ok_or(DispatchError::BadArgs)?;
                    let m = state
                        .members
                        .iter_mut()
                        .find(|m| m.name.eq_ignore_ascii_case(&target_member))
                        .ok_or(DispatchError::UnknownAddress)?;
                    m.channels.retain(|c| !c.eq_ignore_ascii_case(&ch));
                    save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                    Ok(format!("@{target_member} unsubscribed from #{ch}"))
                }
                SwarmChannelAction::Archive => {
                    let ch = channel
                        .as_deref()
                        .map(|c| c.trim().trim_start_matches('#').to_ascii_lowercase())
                        .filter(|c| !c.is_empty() && c != "main")
                        .ok_or(DispatchError::BadArgs)?;
                    state.engine.get_or_insert_with(|| "kite".to_string());
                    let c = state
                        .channels
                        .iter_mut()
                        .find(|c| c.name == ch)
                        .ok_or(DispatchError::UnknownAddress)?;
                    c.archived = true;
                    save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                    Ok(format!("channel #{ch} archived"))
                }
            },
            SwarmCommand::View {
                view_json,
                view_html,
            } => {
                if view_json.is_none() && view_html.is_none() {
                    return Err(DispatchError::BadArgs);
                }
                state.engine.get_or_insert_with(|| "kite".to_string());
                let now = now_ms();
                if caller_name != "coordinator" {
                    if let Some(member) = state
                        .members
                        .iter_mut()
                        .find(|m| m.name.eq_ignore_ascii_case(&caller_name))
                    {
                        member.last_active_unix_ms = Some(now);
                    }
                }
                let overview_dir = swarm_overview_dir(&path, &state.swarm_id);
                let mut errors: Vec<String> = Vec::new();
                let mut any_saved = false;

                if let Some(raw_json) = view_json {
                    if raw_json.len() > MAX_OVERVIEW_BYTES {
                        errors.push(format!(
                            "view.json exceeds 64 KB cap ({} bytes > {MAX_OVERVIEW_BYTES})",
                            raw_json.len()
                        ));
                    } else {
                        match serde_json::from_str::<Value>(raw_json) {
                            Ok(val) => match validate_view_json_shape(&val) {
                                Ok(()) => {
                                    let _ = fs::create_dir_all(&overview_dir);
                                    if let Ok(pretty) = serde_json::to_string_pretty(&val) {
                                        let _ = fs::write(overview_dir.join("view.json"), pretty);
                                    }
                                    state.view_json = Some(val);
                                    state.view_updated_at_unix_ms = Some(now);
                                    any_saved = true;
                                }
                                Err(shape_err) => {
                                    errors.push(shape_err);
                                }
                            },
                            Err(err) => {
                                errors.push(format!("invalid view.json: {err}"));
                            }
                        }
                    }
                }

                if let Some(raw_html) = view_html {
                    if raw_html.len() > MAX_OVERVIEW_BYTES {
                        errors.push(format!(
                            "view.html exceeds 64 KB cap ({} bytes > {MAX_OVERVIEW_BYTES}); keeping previous overview",
                            raw_html.len()
                        ));
                    } else if raw_html.trim().is_empty() {
                        state.view_html = None;
                        let html_path = overview_dir.join("view.html");
                        if html_path.exists() {
                            let _ = fs::remove_file(html_path);
                        }
                    } else {
                        let _ = fs::create_dir_all(&overview_dir);
                        let _ = fs::write(overview_dir.join("view.html"), raw_html);
                        state.view_html = Some(raw_html.clone());
                        state.view_updated_at_unix_ms = Some(now);
                        any_saved = true;
                    }
                }

                state.view_error = if errors.is_empty() {
                    None
                } else {
                    Some(errors.join("; "))
                };
                save_and_broadcast_swarm(&coord_tid, &path, &mut state);
                if errors.is_empty() {
                    Ok(format!("overview saved ({})", state.swarm_id))
                } else if any_saved {
                    Ok(format!("overview saved with warning: {}", errors.join("; ")))
                } else {
                    Ok(format!("overview rejected: {}", errors.join("; ")))
                }
            }
            SwarmCommand::Wait { .. } | SwarmCommand::Add { .. } | SwarmCommand::Model { .. } => {
                unreachable!()
            }
        }
    }?;

    // Cancel killed worker turns and launch woken/added worker turns outside all locks
    // so finish_run / start_turn / tests cannot deadlock on swarm_state_lock.
    for cid in pending_kills {
        crate::chat::cancel_turn(&cid);
        crate::chat::subagents::sync_child_thread_to_parent(&cid);
        try_remove_clean_worktree(&cid);
    }

    launch_pending_turns(&coord_tid, cwd, launcher, pending_launches);

    if maybe_wake_coord {
        maybe_wake_idle_coordinator(&coord_tid, cwd, launcher);
    }

    Ok(result_text)
}

pub fn mark_swarm_read(coord_tid: &str, seq: Option<u64>) -> Result<u64, DispatchError> {
    let tid = coord_tid.trim();
    if tid.is_empty() {
        return Err(DispatchError::BadArgs);
    }
    let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
    let (mut state, path) = load_swarm_state(tid, None);
    let latest_seq = state.posts.iter().map(|p| p.seq).max().unwrap_or(0);
    let target_seq = match seq {
        Some(s) => s,
        None => latest_seq,
    };
    let next = state.human_last_read_seq.max(target_seq);
    if next != state.human_last_read_seq {
        state.human_last_read_seq = next;
        save_and_broadcast_swarm(tid, &path, &mut state);
    }
    Ok(state.human_last_read_seq)
}

fn validate_view_json_shape(val: &Value) -> Result<(), String> {
    let Some(obj) = val.as_object() else {
        return Err("view.json must be a JSON object".to_string());
    };
    for key in ["attention", "workstreams", "milestones", "risks"] {
        if let Some(field) = obj.get(key) {
            if !field.is_null() && !field.is_array() {
                return Err(format!("invalid view.json: field '{key}' must be an array"));
            }
        }
    }
    for key in ["phase", "feedback_ack"] {
        if let Some(field) = obj.get(key) {
            if !field.is_null() && !field.is_object() {
                return Err(format!(
                    "invalid view.json: field '{key}' must be an object"
                ));
            }
        }
    }
    Ok(())
}

