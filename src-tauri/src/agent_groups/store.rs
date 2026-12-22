use super::mentions::resolve_group_turn_targets;
use super::types::{
    dedupe_preserving_order, is_halted_by_cascade_stop, normalize_reply_mode, now_unix_ms,
    AgentGroupMessage, AgentGroupPostResult, AgentGroupRoom, AgentGroupRoutingReceipt,
    MAX_GROUP_MESSAGE_CHARS, MAX_GROUP_TURN_DEPTH, MAX_ROOM_DESCRIPTION_CHARS, MAX_ROOM_NAME_CHARS,
};
use crate::agent_mind::types::AgentMindError;
use crate::agent_mind::utils::{display_ok, ensure_agent_id, has_disallowed_control, prepare_file};
use crate::persist::AgentProfile;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

pub(crate) static GROUPS_FILE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn groups_index_path(root: &Path) -> PathBuf {
    root.join("groups.json")
}

pub(crate) fn groups_dir_path(root: &Path) -> PathBuf {
    root.join("groups")
}

pub(crate) fn group_messages_path(root: &Path, group_id: &str) -> PathBuf {
    groups_dir_path(root).join(format!("{group_id}.json"))
}

pub(crate) fn group_routing_path(root: &Path, group_id: &str) -> PathBuf {
    groups_dir_path(root).join(format!("{group_id}.routing.json"))
}

pub(crate) fn read_groups_at(root: &Path) -> Result<Vec<AgentGroupRoom>, AgentMindError> {
    let path = groups_index_path(root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|_| {
        AgentMindError::new("group_read_failed", "Kite could not read saved group rooms.")
    })?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<AgentGroupRoom>>(&raw).map_err(|_| {
        AgentMindError::new("group_read_failed", "Saved group rooms file is corrupted.")
    })
}

pub(crate) fn write_groups_at(root: &Path, rooms: &[AgentGroupRoom]) -> Result<(), AgentMindError> {
    let path = groups_index_path(root);
    prepare_file(root, &path)?;
    let json_text = serde_json::to_string_pretty(rooms).map_err(|_| {
        AgentMindError::new("group_write_failed", "Kite could not serialize group rooms.")
    })?;
    fs::write(&path, json_text).map_err(|_| {
        AgentMindError::new("group_write_failed", "Kite could not save group rooms.")
    })
}

pub(crate) fn read_group_messages_at(
    root: &Path,
    group_id: &str,
) -> Result<Vec<AgentGroupMessage>, AgentMindError> {
    ensure_agent_id(group_id)?;
    let path = group_messages_path(root, group_id);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|_| {
        AgentMindError::new(
            "group_messages_read_failed",
            "Kite could not read group room messages.",
        )
    })?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<AgentGroupMessage>>(&raw).map_err(|_| {
        AgentMindError::new(
            "group_messages_read_failed",
            "Group room message history is corrupted.",
        )
    })
}

pub(crate) fn write_group_messages_at(
    root: &Path,
    group_id: &str,
    messages: &[AgentGroupMessage],
) -> Result<(), AgentMindError> {
    ensure_agent_id(group_id)?;
    let path = group_messages_path(root, group_id);
    prepare_file(root, &path)?;
    let json_text = serde_json::to_string_pretty(messages).map_err(|_| {
        AgentMindError::new(
            "group_messages_write_failed",
            "Kite could not serialize group room messages.",
        )
    })?;
    fs::write(&path, json_text).map_err(|_| {
        AgentMindError::new(
            "group_messages_write_failed",
            "Kite could not store group room messages.",
        )
    })
}

pub(crate) fn append_routing_receipt_at(
    root: &Path,
    group_id: &str,
    receipt: AgentGroupRoutingReceipt,
) -> Result<(), AgentMindError> {
    ensure_agent_id(group_id)?;
    let path = group_routing_path(root, group_id);
    prepare_file(root, &path)?;
    let mut existing: Vec<AgentGroupRoutingReceipt> = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    existing.push(receipt);
    let json_text = serde_json::to_string_pretty(&existing).map_err(|_| {
        AgentMindError::new(
            "group_routing_write_failed",
            "Kite could not serialize group routing trace.",
        )
    })?;
    fs::write(&path, json_text).map_err(|_| {
        AgentMindError::new(
            "group_routing_write_failed",
            "Kite could not store group routing trace.",
        )
    })
}

fn validate_room_fields(
    name: &str,
    description: &str,
    member_agent_ids: Vec<String>,
    all_agents: &[AgentProfile],
) -> Result<(String, String, Vec<String>), AgentMindError> {
    let trimmed_name = name.trim().to_string();
    if trimmed_name.is_empty() || !display_ok(&trimmed_name, MAX_ROOM_NAME_CHARS) {
        return Err(AgentMindError::new(
            "group_invalid_name",
            "Group room name must be between 1 and 120 valid characters.",
        ));
    }

    let trimmed_desc = description.trim().to_string();
    if trimmed_desc.chars().count() > MAX_ROOM_DESCRIPTION_CHARS
        || has_disallowed_control(&trimmed_desc)
    {
        return Err(AgentMindError::new(
            "group_invalid_description",
            "Group room description exceeds 600 characters or contains control characters.",
        ));
    }

    let distinct_members = dedupe_preserving_order(member_agent_ids);
    for id in &distinct_members {
        ensure_agent_id(id)?;
        if !all_agents.iter().any(|agent| &agent.id == id) {
            return Err(AgentMindError::new(
                "group_unknown_member",
                "All selected group members must be existing agents.",
            ));
        }
    }
    if distinct_members.len() < 2 {
        return Err(AgentMindError::new(
            "group_insufficient_members",
            "A group room requires at least 2 distinct member agents.",
        ));
    }

    Ok((trimmed_name, trimmed_desc, distinct_members))
}

fn validate_reply_mode(reply_mode: Option<&str>) -> Result<String, AgentMindError> {
    normalize_reply_mode(reply_mode).ok_or_else(|| {
        AgentMindError::new(
            "group_invalid_reply_mode",
            "Group room replyMode must be one of: mentions, all, lead.",
        )
    })
}

pub(crate) fn list_agent_groups_at(
    root: &Path,
    workspace_id: Option<&str>,
) -> Result<Vec<AgentGroupRoom>, AgentMindError> {
    let _guard = GROUPS_FILE_LOCK
        .lock()
        .map_err(|_| AgentMindError::new("group_lock_failed", "Group storage lock poisoned."))?;
    let mut rooms = read_groups_at(root)?;
    if let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
        rooms.retain(|room| room.workspace_id.as_deref() == Some(ws_id));
    }
    rooms.sort_by(|a, b| {
        b.updated_at_unix_ms
            .cmp(&a.updated_at_unix_ms)
            .then_with(|| b.created_at_unix_ms.cmp(&a.created_at_unix_ms))
    });
    Ok(rooms)
}

pub(crate) fn create_agent_group_at(
    root: &Path,
    all_agents: &[AgentProfile],
    name: &str,
    description: &str,
    member_agent_ids: Vec<String>,
    workspace_id: Option<String>,
) -> Result<AgentGroupRoom, AgentMindError> {
    create_agent_group_with_mode_at(
        root,
        all_agents,
        name,
        description,
        member_agent_ids,
        workspace_id,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn create_agent_group_with_mode_at(
    root: &Path,
    all_agents: &[AgentProfile],
    name: &str,
    description: &str,
    member_agent_ids: Vec<String>,
    workspace_id: Option<String>,
    reply_mode: Option<&str>,
) -> Result<AgentGroupRoom, AgentMindError> {
    let (clean_name, clean_desc, clean_members) =
        validate_room_fields(name, description, member_agent_ids, all_agents)?;
    let clean_reply_mode = validate_reply_mode(reply_mode)?;
    let _guard = GROUPS_FILE_LOCK
        .lock()
        .map_err(|_| AgentMindError::new("group_lock_failed", "Group storage lock poisoned."))?;
    let mut rooms = read_groups_at(root)?;
    let now = now_unix_ms();
    let room = AgentGroupRoom {
        id: Uuid::new_v4().to_string(),
        name: clean_name,
        description: clean_desc,
        member_agent_ids: clean_members,
        workspace_id: workspace_id
            .map(|w| w.trim().to_string())
            .filter(|w| !w.is_empty()),
        reply_mode: clean_reply_mode,
        stopped_through_unix_ms: None,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
    };
    rooms.push(room.clone());
    write_groups_at(root, &rooms)?;
    Ok(room)
}

pub(crate) fn update_agent_group_at(
    root: &Path,
    all_agents: &[AgentProfile],
    group_id: &str,
    name: &str,
    description: Option<&str>,
    member_agent_ids: Vec<String>,
    workspace_id: Option<Option<String>>,
) -> Result<AgentGroupRoom, AgentMindError> {
    update_agent_group_with_mode_at(
        root,
        all_agents,
        group_id,
        name,
        description,
        member_agent_ids,
        workspace_id,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_agent_group_with_mode_at(
    root: &Path,
    all_agents: &[AgentProfile],
    group_id: &str,
    name: &str,
    description: Option<&str>,
    member_agent_ids: Vec<String>,
    workspace_id: Option<Option<String>>,
    reply_mode: Option<&str>,
) -> Result<AgentGroupRoom, AgentMindError> {
    ensure_agent_id(group_id)?;
    let _guard = GROUPS_FILE_LOCK
        .lock()
        .map_err(|_| AgentMindError::new("group_lock_failed", "Group storage lock poisoned."))?;
    let mut rooms = read_groups_at(root)?;
    let idx = rooms
        .iter()
        .position(|room| room.id == group_id)
        .ok_or_else(|| AgentMindError::new("group_not_found", "Group room does not exist."))?;

    let next_desc = description.unwrap_or(&rooms[idx].description);
    let (clean_name, clean_desc, clean_members) =
        validate_room_fields(name, next_desc, member_agent_ids, all_agents)?;

    rooms[idx].name = clean_name;
    rooms[idx].description = clean_desc;
    rooms[idx].member_agent_ids = clean_members;
    if let Some(next_ws) = workspace_id {
        rooms[idx].workspace_id = next_ws.map(|w| w.trim().to_string()).filter(|w| !w.is_empty());
    }
    if let Some(raw_mode) = reply_mode {
        rooms[idx].reply_mode = validate_reply_mode(Some(raw_mode))?;
    }
    rooms[idx].updated_at_unix_ms = now_unix_ms();
    let updated = rooms[idx].clone();
    write_groups_at(root, &rooms)?;
    Ok(updated)
}

pub fn stop_agent_group_cascade_at(
    root: &Path,
    group_id: &str,
    stopped_through_unix_ms: Option<i64>,
) -> Result<AgentGroupRoom, AgentMindError> {
    ensure_agent_id(group_id)?;
    let _guard = GROUPS_FILE_LOCK
        .lock()
        .map_err(|_| AgentMindError::new("group_lock_failed", "Group storage lock poisoned."))?;
    let mut rooms = read_groups_at(root)?;
    let idx = rooms
        .iter()
        .position(|room| room.id == group_id)
        .ok_or_else(|| AgentMindError::new("group_not_found", "Group room does not exist."))?;

    let now = now_unix_ms();
    let requested = stopped_through_unix_ms.unwrap_or(now);
    let watermark = rooms[idx]
        .stopped_through_unix_ms
        .map(|existing| existing.max(requested))
        .unwrap_or(requested);
    rooms[idx].stopped_through_unix_ms = Some(watermark);
    rooms[idx].updated_at_unix_ms = now;
    let updated = rooms[idx].clone();
    write_groups_at(root, &rooms)?;
    Ok(updated)
}

pub(crate) fn delete_agent_group_at(root: &Path, group_id: &str) -> Result<Value, AgentMindError> {
    ensure_agent_id(group_id)?;
    let _guard = GROUPS_FILE_LOCK
        .lock()
        .map_err(|_| AgentMindError::new("group_lock_failed", "Group storage lock poisoned."))?;
    let mut rooms = read_groups_at(root)?;
    let before = rooms.len();
    rooms.retain(|room| room.id != group_id);
    if rooms.len() == before {
        return Err(AgentMindError::new(
            "group_not_found",
            "Group room does not exist.",
        ));
    }
    write_groups_at(root, &rooms)?;
    let msg_path = group_messages_path(root, group_id);
    if msg_path.exists() {
        let _ = fs::remove_file(&msg_path);
    }
    let routing_path = group_routing_path(root, group_id);
    if routing_path.exists() {
        let _ = fs::remove_file(&routing_path);
    }
    Ok(json!({ "deleted": true, "groupId": group_id }))
}

pub(crate) fn load_agent_group_messages_at(
    root: &Path,
    group_id: &str,
) -> Result<Vec<AgentGroupMessage>, AgentMindError> {
    ensure_agent_id(group_id)?;
    let _guard = GROUPS_FILE_LOCK
        .lock()
        .map_err(|_| AgentMindError::new("group_lock_failed", "Group storage lock poisoned."))?;
    let rooms = read_groups_at(root)?;
    if !rooms.iter().any(|room| room.id == group_id) {
        return Err(AgentMindError::new(
            "group_not_found",
            "Group room does not exist.",
        ));
    }
    let mut messages = read_group_messages_at(root, group_id)?;
    messages.sort_by_key(|m| m.created_at_unix_ms);
    Ok(messages)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn post_agent_group_message_at(
    root: &Path,
    all_agents: &[AgentProfile],
    group_id: &str,
    body: &str,
    sender_kind: &str,
    sender_id: Option<&str>,
    sender_name: Option<&str>,
    reply_audience: Vec<String>,
    turn_depth: u32,
) -> Result<AgentGroupPostResult, AgentMindError> {
    post_agent_group_message_with_origin_at(
        root,
        all_agents,
        group_id,
        body,
        sender_kind,
        sender_id,
        sender_name,
        reply_audience,
        turn_depth,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn post_agent_group_message_with_origin_at(
    root: &Path,
    all_agents: &[AgentProfile],
    group_id: &str,
    body: &str,
    sender_kind: &str,
    sender_id: Option<&str>,
    sender_name: Option<&str>,
    reply_audience: Vec<String>,
    turn_depth: u32,
    origin_unix_ms: Option<i64>,
) -> Result<AgentGroupPostResult, AgentMindError> {
    ensure_agent_id(group_id)?;
    let trimmed_body = body.trim().to_string();
    if trimmed_body.is_empty()
        || trimmed_body.chars().count() > MAX_GROUP_MESSAGE_CHARS
        || has_disallowed_control(&trimmed_body)
    {
        return Err(AgentMindError::new(
            "group_invalid_message",
            "Message body must be non-empty and under 32,000 valid characters.",
        ));
    }

    let normalized_kind = match sender_kind.trim() {
        "" | "builder" => "builder",
        "agent" => "agent",
        "system" => "system",
        _ => {
            return Err(AgentMindError::new(
                "group_invalid_sender_kind",
                "senderKind must be builder, agent, or system.",
            ))
        }
    };

    let _guard = GROUPS_FILE_LOCK
        .lock()
        .map_err(|_| AgentMindError::new("group_lock_failed", "Group storage lock poisoned."))?;
    let mut rooms = read_groups_at(root)?;
    let room_idx = rooms
        .iter()
        .position(|room| room.id == group_id)
        .ok_or_else(|| AgentMindError::new("group_not_found", "Group room does not exist."))?;
    let room = rooms[room_idx].clone();

    let (resolved_sender_id, resolved_sender_name) = match normalized_kind {
        "agent" => {
            let sid = sender_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AgentMindError::new("group_invalid_sender", "Agent senderId is required.")
                })?;
            ensure_agent_id(sid)?;
            let profile = all_agents.iter().find(|a| a.id == sid).ok_or_else(|| {
                AgentMindError::new("group_unknown_sender", "Sender agent does not exist.")
            })?;
            let sname = sender_name
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| profile.name.clone());
            (sid.to_string(), sname)
        }
        "system" => (
            sender_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("system")
                .to_string(),
            sender_name
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("System")
                .to_string(),
        ),
        _ => (
            sender_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("builder")
                .to_string(),
            sender_name
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Builder")
                .to_string(),
        ),
    };

    let now = now_unix_ms();
    let effective_origin = origin_unix_ms.unwrap_or(now);
    let halted_by_stop = is_halted_by_cascade_stop(&room, turn_depth, effective_origin);

    let (mentioned_agent_ids, mut routed_agent_ids) = resolve_group_turn_targets(
        &room,
        all_agents,
        &trimmed_body,
        normalized_kind,
        &resolved_sender_id,
        turn_depth,
    );

    let member_set: HashSet<&str> = room.member_agent_ids.iter().map(String::as_str).collect();
    let explicit_audience: Vec<String> = dedupe_preserving_order(reply_audience)
        .into_iter()
        .filter(|id| member_set.contains(id.as_str()))
        .collect();

    if mentioned_agent_ids.is_empty()
        && !explicit_audience.is_empty()
        && turn_depth < MAX_GROUP_TURN_DEPTH
    {
        routed_agent_ids = explicit_audience
            .iter()
            .filter(|id| !(normalized_kind == "agent" && *id == &resolved_sender_id))
            .cloned()
            .collect();
    }

    if halted_by_stop {
        routed_agent_ids.clear();
    }

    let audience = if !routed_agent_ids.is_empty() {
        routed_agent_ids.clone()
    } else if !explicit_audience.is_empty() {
        explicit_audience
    } else {
        Vec::new()
    };

    let message = AgentGroupMessage {
        id: Uuid::new_v4().to_string(),
        group_id: group_id.to_string(),
        sender_kind: normalized_kind.to_string(),
        sender_id: resolved_sender_id.clone(),
        sender_name: resolved_sender_name,
        body: trimmed_body,
        mentioned_agent_ids: mentioned_agent_ids.clone(),
        audience,
        turn_depth,
        created_at_unix_ms: now,
    };

    let mut messages = read_group_messages_at(root, group_id)?;
    messages.push(message.clone());
    write_group_messages_at(root, group_id, &messages)?;

    let receipt = AgentGroupRoutingReceipt {
        id: Uuid::new_v4().to_string(),
        group_id: group_id.to_string(),
        message_id: message.id.clone(),
        sender_kind: normalized_kind.to_string(),
        sender_id: resolved_sender_id,
        turn_depth,
        mentioned_agent_ids,
        routed_agent_ids: routed_agent_ids.clone(),
        halted_by_loop_guard: turn_depth >= MAX_GROUP_TURN_DEPTH,
        halted_by_stop,
        created_at_unix_ms: now,
    };
    append_routing_receipt_at(root, group_id, receipt)?;

    rooms[room_idx].updated_at_unix_ms = now;
    write_groups_at(root, &rooms)?;

    Ok(AgentGroupPostResult {
        message,
        routed_agent_ids,
    })
}
