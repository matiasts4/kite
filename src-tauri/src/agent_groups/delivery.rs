use super::store::{
    post_agent_group_message_with_origin_at, read_group_messages_at, read_groups_at,
    GROUPS_FILE_LOCK,
};
use super::types::{
    is_halted_by_cascade_stop, now_unix_ms, AgentGroupMessage, AgentGroupRoom,
    MAX_GROUP_TURN_DEPTH,
};
use crate::agent_mind::types::AgentMindError;
use crate::persist::{agents, AgentProfile};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::path::PathBuf;
use std::time::Duration;
use tauri::Emitter;

pub(crate) fn current_agents_snapshot() -> Result<Vec<AgentProfile>, AgentMindError> {
    agents()
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| AgentMindError::new("agent_data_failed", "Agent data could not be read."))
}

pub fn build_group_room_turn_prompt(
    room: &AgentGroupRoom,
    target_agent: &AgentProfile,
    members: &[AgentProfile],
    recent_messages: &[AgentGroupMessage],
    turn_depth: u32,
) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("Group Room: {}", room.name));
    if !room.description.trim().is_empty() {
        lines.push(format!("Room Charter: {}", room.description.trim()));
    }
    lines.push(String::new());
    lines.push("Room Members:".to_string());
    for member in members {
        let marker = if member.id == target_agent.id {
            " (you)"
        } else {
            ""
        };
        let mention = if member.name.contains(char::is_whitespace) {
            format!("@\"{}\"", member.name.trim())
        } else {
            format!("@{}", member.name.trim())
        };
        lines.push(format!(
            "- {}{} [{}] ({})",
            member.name, marker, member.engine, mention
        ));
    }

    lines.push(String::new());
    lines.push("Recent Room Messages:".to_string());
    let start = recent_messages.len().saturating_sub(12);
    let window = &recent_messages[start..];
    if window.is_empty() {
        lines.push("(No prior messages)".to_string());
    } else {
        for msg in window {
            lines.push(format!(
                "- [depth {}] {} ({}): {}",
                msg.turn_depth, msg.sender_name, msg.sender_kind, msg.body
            ));
        }
    }

    lines.push(String::new());
    lines.push("Instructions:".to_string());
    lines.push(format!(
        "Respond concisely as {} to the latest message in this room.",
        target_agent.name
    ));
    lines.push(
        "Only @mention another room member when a handoff or specific follow-up from them is genuinely needed."
            .to_string(),
    );
    lines.push(format!(
        "Group turn depth: {turn_depth}/{MAX_GROUP_TURN_DEPTH} (automatic @mention routing halts at depth {MAX_GROUP_TURN_DEPTH})."
    ));
    if turn_depth >= MAX_GROUP_TURN_DEPTH {
        lines.push(
            "You are at the final automatic hop; provide a concluding response without requesting further automated handoffs."
                .to_string(),
        );
    }

    lines.join("\n")
}

pub fn emit_group_room_updated(
    group_id: &str,
    active_agent_ids: &[String],
    latest_message: Option<&AgentGroupMessage>,
    error: Option<&str>,
) {
    if let Some(app) = crate::get_app_handle() {
        let _ = app.emit(
            "kite:agent-group-updated",
            json!({
                "groupId": group_id,
                "activeAgentIds": active_agent_ids,
                "latestMessage": latest_message,
                "error": error,
            }),
        );
    }
}

pub fn should_dispatch_group_turn(
    routed_agent_ids: &[String],
    turn_depth: u32,
    dispatch: bool,
) -> bool {
    !crate::estop::is_estop_active()
        && dispatch
        && !routed_agent_ids.is_empty()
        && turn_depth < MAX_GROUP_TURN_DEPTH
}

fn chat_provider_for_engine(engine: &str) -> &'static str {
    match engine.trim().to_ascii_lowercase().as_str() {
        "codex" => "codex",
        "cursor" | "cursor-agent" => "cursor",
        "grok" => "grok",
        "opencode" | "open-code" => "opencode",
        "antigravity" | "agy" => "antigravity",
        "gemini" => "gemini",
        _ => "claude",
    }
}

fn active_queue_agent_ids(queue: &VecDeque<(String, u32, i64)>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (id, _, _) in queue {
        if seen.insert(id.clone()) {
            out.push(id.clone());
        }
    }
    out
}

fn run_group_agent_turn(
    room: &AgentGroupRoom,
    target_agent: &AgentProfile,
    prompt: &str,
) -> Result<String, String> {
    if crate::estop::is_estop_active() {
        return Err("Global E-STOP is active.".to_string());
    }
    let provider = chat_provider_for_engine(&target_agent.engine);
    let thread = crate::chat::create_thread(
        Some(&target_agent.id),
        &format!("Group: {} · {}", room.name, target_agent.name),
        provider,
        room.workspace_id.as_deref(),
    );
    let thread_id = thread
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .ok_or_else(|| {
            format!(
                "Failed to create room turn thread for '{}'.",
                target_agent.name
            )
        })?;

    let mut patch = json!({ "provider": provider });
    if let Some(mode) = target_agent
        .default_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        patch["mode"] = json!(mode);
    }
    if let Some(plan) = target_agent.default_plan {
        patch["plan"] = json!(plan);
    }
    if let Some(model) = target_agent
        .default_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        patch["model"] = json!(model);
    }
    if !target_agent.default_provider_options.is_empty() {
        patch["providerOptions"] = json!(target_agent.default_provider_options);
        if let Some(effort) = target_agent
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
    let _ = crate::chat::configure_thread(&thread_id, &patch);

    let started = crate::chat::start_turn(
        &thread_id,
        Some(&target_agent.id),
        prompt,
        Vec::new(),
        None,
    );
    let chat_run_id = started
        .get("runId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            format!(
                "Agent '{}' failed to start group room turn.",
                target_agent.name
            )
        })?
        .to_string();

    let timeout_secs = crate::agents::load_agent_autonomy_config(&target_agent.id)
        .max_duration_secs
        .unwrap_or(300)
        .clamp(30, 600);
    let output = crate::agent_playbooks::await_turn_settlement(
        &thread_id,
        &chat_run_id,
        Duration::from_secs(timeout_secs),
    )?;
    let reply = if !output.trim().is_empty() {
        output
    } else {
        crate::chat::subagents::extract_final_assistant_text(&thread_id)
    };
    Ok(reply)
}

pub fn spawn_group_room_dispatch(
    root: PathBuf,
    group_id: String,
    routed_agent_ids: Vec<String>,
    next_turn_depth: u32,
) {
    spawn_group_room_dispatch_with_origin(
        root,
        group_id,
        routed_agent_ids,
        next_turn_depth,
        now_unix_ms(),
    );
}

pub fn spawn_group_room_dispatch_with_origin(
    root: PathBuf,
    group_id: String,
    routed_agent_ids: Vec<String>,
    next_turn_depth: u32,
    origin_unix_ms: i64,
) {
    if cfg!(test)
        || crate::estop::is_estop_active()
        || routed_agent_ids.is_empty()
        || next_turn_depth == 0
        || next_turn_depth > MAX_GROUP_TURN_DEPTH
    {
        return;
    }

    std::thread::spawn(move || {
        const MAX_DISPATCH_STEPS: usize = 24;
        let mut queue: VecDeque<(String, u32, i64)> = routed_agent_ids
            .into_iter()
            .map(|id| (id, next_turn_depth, origin_unix_ms))
            .collect();
        let initial_active = active_queue_agent_ids(&queue);
        emit_group_room_updated(&group_id, &initial_active, None, None);

        let mut steps = 0usize;
        while let Some((target_agent_id, turn_depth, item_origin_ms)) = queue.pop_front() {
            if crate::estop::is_estop_active() {
                emit_group_room_updated(&group_id, &[], None, Some("Global E-STOP is active."));
                return;
            }
            if turn_depth > MAX_GROUP_TURN_DEPTH || steps >= MAX_DISPATCH_STEPS {
                continue;
            }
            steps += 1;

            let snapshot = {
                let all_agents = match current_agents_snapshot() {
                    Ok(list) => list,
                    Err(err) => {
                        emit_group_room_updated(&group_id, &[], None, Some(&err.message));
                        return;
                    }
                };
                let _guard = match GROUPS_FILE_LOCK.lock() {
                    Ok(g) => g,
                    Err(_) => {
                        emit_group_room_updated(
                            &group_id,
                            &[],
                            None,
                            Some("Group storage lock poisoned."),
                        );
                        return;
                    }
                };
                let rooms = match read_groups_at(&root) {
                    Ok(r) => r,
                    Err(err) => {
                        emit_group_room_updated(&group_id, &[], None, Some(&err.message));
                        return;
                    }
                };
                let Some(room) = rooms.into_iter().find(|r| r.id == group_id) else {
                    emit_group_room_updated(&group_id, &[], None, None);
                    return;
                };
                let mut recent = read_group_messages_at(&root, &group_id).unwrap_or_default();
                recent.sort_by_key(|m| m.created_at_unix_ms);
                (all_agents, room, recent)
            };

            let (all_agents, room, recent_messages) = snapshot;
            if is_halted_by_cascade_stop(&room, turn_depth, item_origin_ms) {
                emit_group_room_updated(&group_id, &[], None, None);
                return;
            }
            if !room.member_agent_ids.contains(&target_agent_id) {
                emit_group_room_updated(&group_id, &active_queue_agent_ids(&queue), None, None);
                continue;
            }
            let Some(target_agent) = all_agents
                .iter()
                .find(|a| a.id == target_agent_id)
                .cloned()
            else {
                emit_group_room_updated(&group_id, &active_queue_agent_ids(&queue), None, None);
                continue;
            };

            let members: Vec<AgentProfile> = room
                .member_agent_ids
                .iter()
                .filter_map(|id| all_agents.iter().find(|a| &a.id == id).cloned())
                .collect();
            let prompt = build_group_room_turn_prompt(
                &room,
                &target_agent,
                &members,
                &recent_messages,
                turn_depth,
            );

            let reply = match run_group_agent_turn(&room, &target_agent, &prompt) {
                Ok(text) => text,
                Err(err) => {
                    emit_group_room_updated(&group_id, &[], None, Some(&err));
                    return;
                }
            };

            if reply.trim().is_empty() {
                emit_group_room_updated(&group_id, &active_queue_agent_ids(&queue), None, None);
                continue;
            }

            match post_agent_group_message_with_origin_at(
                &root,
                &all_agents,
                &group_id,
                &reply,
                "agent",
                Some(&target_agent.id),
                Some(&target_agent.name),
                Vec::new(),
                turn_depth,
                Some(item_origin_ms),
            ) {
                Ok(posted) => {
                    if !posted.routed_agent_ids.is_empty() && turn_depth < MAX_GROUP_TURN_DEPTH {
                        let next_hop = turn_depth + 1;
                        if next_hop <= MAX_GROUP_TURN_DEPTH {
                            for next_id in posted.routed_agent_ids {
                                queue.push_back((next_id, next_hop, item_origin_ms));
                            }
                        }
                    }
                    let remaining = active_queue_agent_ids(&queue);
                    emit_group_room_updated(&group_id, &remaining, Some(&posted.message), None);
                }
                Err(err) => {
                    emit_group_room_updated(&group_id, &[], None, Some(&err.message));
                    return;
                }
            }
        }

        emit_group_room_updated(&group_id, &[], None, None);
    });
}
