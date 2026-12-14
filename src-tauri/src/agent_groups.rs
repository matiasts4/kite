use crate::agent_mind::types::AgentMindError;
use crate::agent_mind::utils::{
    agents_root, display_ok, ensure_agent_id, has_disallowed_control, prepare_file, request_body,
};
use crate::persist::{agents, AgentProfile};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Emitter;
use uuid::Uuid;

const MAX_ROOM_NAME_CHARS: usize = 120;
const MAX_ROOM_DESCRIPTION_CHARS: usize = 600;
const MAX_GROUP_MESSAGE_CHARS: usize = 32_000;
pub const MAX_GROUP_TURN_DEPTH: u32 = 3;

static GROUPS_FILE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupRoom {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub member_agent_ids: Vec<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupMessage {
    pub id: String,
    pub group_id: String,
    pub sender_kind: String,
    pub sender_id: String,
    pub sender_name: String,
    pub body: String,
    #[serde(default)]
    pub mentioned_agent_ids: Vec<String>,
    #[serde(default)]
    pub audience: Vec<String>,
    #[serde(default)]
    pub turn_depth: u32,
    pub created_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupPostResult {
    pub message: AgentGroupMessage,
    pub routed_agent_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupRoutingReceipt {
    pub id: String,
    pub group_id: String,
    pub message_id: String,
    pub sender_kind: String,
    pub sender_id: String,
    pub turn_depth: u32,
    pub mentioned_agent_ids: Vec<String>,
    pub routed_agent_ids: Vec<String>,
    pub halted_by_loop_guard: bool,
    pub created_at_unix_ms: i64,
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn groups_index_path(root: &Path) -> PathBuf {
    root.join("groups.json")
}

fn groups_dir_path(root: &Path) -> PathBuf {
    root.join("groups")
}

fn group_messages_path(root: &Path, group_id: &str) -> PathBuf {
    groups_dir_path(root).join(format!("{group_id}.json"))
}

fn group_routing_path(root: &Path, group_id: &str) -> PathBuf {
    groups_dir_path(root).join(format!("{group_id}.routing.json"))
}

fn slugify_agent_name(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    slug
}

fn is_mention_boundary_char(ch: char) -> bool {
    !ch.is_ascii_alphanumeric() && ch != '_' && ch != '-'
}

fn dedupe_preserving_order(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        let trimmed = id.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            out.push(trimmed);
        }
    }
    out
}

/// Deterministically resolves `@mention` targets and routed agent IDs for a group turn.
///
/// Matches `@AgentName`, quoted `@"Multi Word"`, or slug `@ship-guard` case-insensitively
/// strictly against `room.member_agent_ids`. Halts automatic routing when `turn_depth >= 3`.
pub fn resolve_group_turn_targets(
    room: &AgentGroupRoom,
    all_agents: &[AgentProfile],
    body: &str,
    sender_kind: &str,
    sender_id: &str,
    turn_depth: u32,
) -> (Vec<String>, Vec<String>) {
    let member_ids = dedupe_preserving_order(room.member_agent_ids.clone());
    struct MemberCandidate {
        id: String,
        name_lower: String,
        slug: String,
    }

    let mut candidates: Vec<MemberCandidate> = member_ids
        .iter()
        .filter_map(|member_id| {
            let profile = all_agents.iter().find(|a| &a.id == member_id)?;
            let name_lower = profile.name.trim().to_ascii_lowercase();
            let slug = slugify_agent_name(&profile.name);
            Some(MemberCandidate {
                id: profile.id.clone(),
                name_lower,
                slug,
            })
        })
        .collect();

    // Match longest full names first when scanning unquoted `@Multi Word` mentions.
    let mut name_order: Vec<usize> = (0..candidates.len()).collect();
    name_order.sort_by(|&a, &b| candidates[b].name_lower.len().cmp(&candidates[a].name_lower.len()));

    let mut mentioned_agent_ids: Vec<String> = Vec::new();
    let mut mentioned_seen: HashSet<String> = HashSet::new();

    let mut idx = 0usize;
    while idx < body.len() {
        let ch = match body[idx..].chars().next() {
            Some(c) => c,
            None => break,
        };
        if ch != '@' {
            idx += ch.len_utf8();
            continue;
        }

        let prev_ok = if idx == 0 {
            true
        } else {
            body[..idx]
                .chars()
                .next_back()
                .map(is_mention_boundary_char)
                .unwrap_or(true)
        };
        if !prev_ok {
            idx += 1;
            continue;
        }

        let after_at = &body[idx + 1..];
        if after_at.starts_with('"') {
            if let Some(rel_end) = after_at[1..].find('"') {
                let raw_quoted = after_at[1..1 + rel_end].trim();
                let quoted_lower = raw_quoted.to_ascii_lowercase();
                let quoted_slug = slugify_agent_name(raw_quoted);
                if let Some(found) = candidates.iter().find(|c| {
                    (!c.name_lower.is_empty() && c.name_lower == quoted_lower)
                        || (!c.slug.is_empty() && c.slug == quoted_slug)
                        || c.id.eq_ignore_ascii_case(raw_quoted)
                }) {
                    if mentioned_seen.insert(found.id.clone()) {
                        mentioned_agent_ids.push(found.id.clone());
                    }
                }
                idx += 1 + 1 + rel_end + 1;
                continue;
            }
        }

        let after_lower = after_at.to_ascii_lowercase();
        let mut matched_full_name = false;
        for &c_idx in &name_order {
            let candidate = &candidates[c_idx];
            if candidate.name_lower.is_empty() || !after_lower.starts_with(&candidate.name_lower) {
                continue;
            }
            let boundary_ok = after_at[candidate.name_lower.len()..]
                .chars()
                .next()
                .map(is_mention_boundary_char)
                .unwrap_or(true);
            if boundary_ok {
                if mentioned_seen.insert(candidate.id.clone()) {
                    mentioned_agent_ids.push(candidate.id.clone());
                }
                idx += 1 + candidate.name_lower.len();
                matched_full_name = true;
                break;
            }
        }
        if matched_full_name {
            continue;
        }

        let token_len = after_at
            .char_indices()
            .take_while(|(_, c)| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .last()
            .map(|(offset, c)| offset + c.len_utf8())
            .unwrap_or(0);
        if token_len > 0 {
            let token = &after_at[..token_len];
            let token_lower = token.to_ascii_lowercase();
            let token_slug = slugify_agent_name(token);
            if let Some(found) = candidates.iter().find(|c| {
                (!c.slug.is_empty() && c.slug == token_slug)
                    || (!c.name_lower.is_empty() && c.name_lower == token_lower)
                    || c.id.eq_ignore_ascii_case(token)
            }) {
                if mentioned_seen.insert(found.id.clone()) {
                    mentioned_agent_ids.push(found.id.clone());
                }
            }
            idx += 1 + token_len;
        } else {
            idx += 1;
        }
    }

    // Drop `candidates` borrow check cleanly.
    candidates.clear();

    if turn_depth >= MAX_GROUP_TURN_DEPTH {
        return (mentioned_agent_ids, Vec::new());
    }

    let mut routed = if !mentioned_agent_ids.is_empty() {
        mentioned_agent_ids.clone()
    } else if sender_kind == "builder" {
        member_ids
    } else {
        Vec::new()
    };

    if sender_kind == "agent" {
        routed.retain(|id| id != sender_id);
    }

    (mentioned_agent_ids, routed)
}

fn read_groups_at(root: &Path) -> Result<Vec<AgentGroupRoom>, AgentMindError> {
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

fn write_groups_at(root: &Path, rooms: &[AgentGroupRoom]) -> Result<(), AgentMindError> {
    let path = groups_index_path(root);
    prepare_file(root, &path)?;
    let json_text = serde_json::to_string_pretty(rooms).map_err(|_| {
        AgentMindError::new("group_write_failed", "Kite could not serialize group rooms.")
    })?;
    fs::write(&path, json_text).map_err(|_| {
        AgentMindError::new("group_write_failed", "Kite could not save group rooms.")
    })
}

fn read_group_messages_at(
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

fn write_group_messages_at(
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

fn append_routing_receipt_at(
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

fn current_agents_snapshot() -> Result<Vec<AgentProfile>, AgentMindError> {
    agents()
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| AgentMindError::new("agent_data_failed", "Agent data could not be read."))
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
    let (clean_name, clean_desc, clean_members) =
        validate_room_fields(name, description, member_agent_ids, all_agents)?;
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
    rooms[idx].updated_at_unix_ms = now_unix_ms();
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
            let sid = sender_id.map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| {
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

    if mentioned_agent_ids.is_empty() && !explicit_audience.is_empty() && turn_depth < MAX_GROUP_TURN_DEPTH {
        routed_agent_ids = explicit_audience
            .iter()
            .filter(|id| !(normalized_kind == "agent" && *id == &resolved_sender_id))
            .cloned()
            .collect();
    }

    let audience = if !routed_agent_ids.is_empty() {
        routed_agent_ids.clone()
    } else if !explicit_audience.is_empty() {
        explicit_audience
    } else {
        Vec::new()
    };

    let now = now_unix_ms();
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

fn active_queue_agent_ids(queue: &VecDeque<(String, u32)>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (id, _) in queue {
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
        let mut queue: VecDeque<(String, u32)> = routed_agent_ids
            .into_iter()
            .map(|id| (id, next_turn_depth))
            .collect();
        let initial_active = active_queue_agent_ids(&queue);
        emit_group_room_updated(&group_id, &initial_active, None, None);

        let mut steps = 0usize;
        while let Some((target_agent_id, turn_depth)) = queue.pop_front() {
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

            match post_agent_group_message_at(
                &root,
                &all_agents,
                &group_id,
                &reply,
                "agent",
                Some(&target_agent.id),
                Some(&target_agent.name),
                Vec::new(),
                turn_depth,
            ) {
                Ok(posted) => {
                    if !posted.routed_agent_ids.is_empty() && turn_depth < MAX_GROUP_TURN_DEPTH {
                        let next_hop = turn_depth + 1;
                        if next_hop <= MAX_GROUP_TURN_DEPTH {
                            for next_id in posted.routed_agent_ids {
                                queue.push_back((next_id, next_hop));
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

fn parse_string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

#[tauri::command]
pub fn list_agent_groups(request: Option<Value>) -> Result<Vec<AgentGroupRoom>, AgentMindError> {
    let req = request.as_ref().map(request_body);
    let workspace_id = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str);
    list_agent_groups_at(&agents_root(), workspace_id)
}

#[tauri::command]
pub fn create_agent_group(request: Value) -> Result<AgentGroupRoom, AgentMindError> {
    let req = request_body(&request);
    let name = req.get("name").and_then(Value::as_str).unwrap_or("");
    let description = req.get("description").and_then(Value::as_str).unwrap_or("");
    let member_agent_ids = parse_string_array(
        req.get("memberAgentIds")
            .or_else(|| req.get("member_agent_ids")),
    );
    let workspace_id = req
        .get("workspaceId")
        .or_else(|| req.get("workspace_id"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let all_agents = current_agents_snapshot()?;
    create_agent_group_at(
        &agents_root(),
        &all_agents,
        name,
        description,
        member_agent_ids,
        workspace_id,
    )
}

#[tauri::command]
pub fn update_agent_group(request: Value) -> Result<AgentGroupRoom, AgentMindError> {
    let req = request_body(&request);
    let group_id = req
        .get("groupId")
        .or_else(|| req.get("group_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let name = req.get("name").and_then(Value::as_str).unwrap_or("");
    let description = req.get("description").and_then(Value::as_str);
    let member_agent_ids = parse_string_array(
        req.get("memberAgentIds")
            .or_else(|| req.get("member_agent_ids")),
    );
    let workspace_id = req
        .get("workspaceId")
        .or_else(|| req.get("workspace_id"))
        .map(|val| val.as_str().map(str::to_string));
    let all_agents = current_agents_snapshot()?;
    update_agent_group_at(
        &agents_root(),
        &all_agents,
        group_id,
        name,
        description,
        member_agent_ids,
        workspace_id,
    )
}

#[tauri::command]
pub fn delete_agent_group(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let group_id = req
        .get("groupId")
        .or_else(|| req.get("group_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    delete_agent_group_at(&agents_root(), group_id)
}

#[tauri::command]
pub fn load_agent_group_messages(request: Value) -> Result<Vec<AgentGroupMessage>, AgentMindError> {
    let req = request_body(&request);
    let group_id = req
        .get("groupId")
        .or_else(|| req.get("group_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    load_agent_group_messages_at(&agents_root(), group_id)
}

#[tauri::command]
pub fn post_agent_group_message(request: Value) -> Result<AgentGroupPostResult, AgentMindError> {
    let req = request_body(&request);
    let group_id = req
        .get("groupId")
        .or_else(|| req.get("group_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let body = req.get("body").and_then(Value::as_str).unwrap_or("");
    let sender_kind = req
        .get("senderKind")
        .or_else(|| req.get("sender_kind"))
        .and_then(Value::as_str)
        .unwrap_or("builder");
    let sender_id = req
        .get("senderId")
        .or_else(|| req.get("sender_id"))
        .and_then(Value::as_str);
    let sender_name = req
        .get("senderName")
        .or_else(|| req.get("sender_name"))
        .and_then(Value::as_str);
    let reply_audience = parse_string_array(
        req.get("replyAudience")
            .or_else(|| req.get("reply_audience"))
            .or_else(|| req.get("audience")),
    );
    let turn_depth = req
        .get("turnDepth")
        .or_else(|| req.get("turn_depth"))
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(0);
    let dispatch = req
        .get("dispatch")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let all_agents = current_agents_snapshot()?;
    let root = agents_root();
    let result = post_agent_group_message_at(
        &root,
        &all_agents,
        group_id,
        body,
        sender_kind,
        sender_id,
        sender_name,
        reply_audience,
        turn_depth,
    )?;
    if should_dispatch_group_turn(&result.routed_agent_ids, result.message.turn_depth, dispatch) {
        spawn_group_room_dispatch(
            root,
            result.message.group_id.clone(),
            result.routed_agent_ids.clone(),
            result.message.turn_depth + 1,
        );
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_agent(id: &str, name: &str) -> AgentProfile {
        AgentProfile {
            id: id.to_string(),
            name: name.to_string(),
            engine: "antigravity".to_string(),
            purpose: String::new(),
            brief: String::new(),
            avatar: None,
            created_at_unix_ms: 1_700_000_000_000,
            pinned: false,
            order: 0,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: None,
            default_plan: None,
            default_model: None,
            default_provider_options: Vec::new(),
            place_display_names: Vec::new(),
            disabled_plugin_ids: Vec::new(),
            proactive_posture: None,
            default_node_id: None,
        }
    }

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kite-agent-groups-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn group_crud_validates_name_and_minimum_two_distinct_known_members() {
        let root = temp_root();
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        let a3 = Uuid::new_v4().to_string();
        let agents_list = vec![
            test_agent(&a1, "Orion"),
            test_agent(&a2, "Ship Guard"),
            test_agent(&a3, "Discovery Architect"),
        ];

        let empty_name = create_agent_group_at(
            &root,
            &agents_list,
            "   ",
            "desc",
            vec![a1.clone(), a2.clone()],
            None,
        )
        .expect_err("empty room name must fail");
        assert_eq!(empty_name.code, "group_invalid_name");

        let duplicate_single = create_agent_group_at(
            &root,
            &agents_list,
            "Solo Room",
            "desc",
            vec![a1.clone(), a1.clone()],
            None,
        )
        .expect_err("duplicate single member must fail < 2 check");
        assert_eq!(duplicate_single.code, "group_insufficient_members");

        let unknown_member = create_agent_group_at(
            &root,
            &agents_list,
            "Bad Member Room",
            "desc",
            vec![a1.clone(), Uuid::new_v4().to_string()],
            None,
        )
        .expect_err("unknown agent must fail");
        assert_eq!(unknown_member.code, "group_unknown_member");

        let created = create_agent_group_at(
            &root,
            &agents_list,
            "Release War Room",
            "Coordinate release verification",
            vec![a1.clone(), a2.clone()],
            Some("ws-1".to_string()),
        )
        .expect("valid group should be created");
        assert_eq!(created.name, "Release War Room");
        assert_eq!(created.member_agent_ids, vec![a1.clone(), a2.clone()]);
        assert!(groups_index_path(&root).exists());

        let listed = list_agent_groups_at(&root, Some("ws-1")).expect("list should succeed");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, created.id);

        let updated = update_agent_group_at(
            &root,
            &agents_list,
            &created.id,
            "Release Council",
            Some("Updated charter"),
            vec![a1.clone(), a2.clone(), a3.clone()],
            None,
        )
        .expect("update should succeed");
        assert_eq!(updated.name, "Release Council");
        assert_eq!(updated.member_agent_ids.len(), 3);

        let deleted = delete_agent_group_at(&root, &created.id).expect("delete should succeed");
        assert_eq!(deleted["deleted"], json!(true));
        assert!(list_agent_groups_at(&root, None).unwrap().is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mention_router_matches_direct_quoted_and_slug_mentions_case_insensitively() {
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        let outsider = Uuid::new_v4().to_string();
        let agents_list = vec![
            test_agent(&a1, "Orion"),
            test_agent(&a2, "Ship Guard"),
            test_agent(&outsider, "Outsider Bot"),
        ];
        let room = AgentGroupRoom {
            id: Uuid::new_v4().to_string(),
            name: "Review Room".to_string(),
            description: String::new(),
            member_agent_ids: vec![a1.clone(), a2.clone()],
            workspace_id: None,
            created_at_unix_ms: 1,
            updated_at_unix_ms: 1,
        };

        let (mentioned, routed) = resolve_group_turn_targets(
            &room,
            &agents_list,
            "Hey @orion and @\"Ship Guard\", ignore @outsider-bot and email foo@ship-guard.com",
            "builder",
            "builder",
            0,
        );
        assert_eq!(mentioned, vec![a1.clone(), a2.clone()]);
        assert_eq!(routed, vec![a1.clone(), a2.clone()]);

        let (slug_mentioned, slug_routed) = resolve_group_turn_targets(
            &room,
            &agents_list,
            "Please check @SHIP-GUARD before merge.",
            "builder",
            "builder",
            0,
        );
        assert_eq!(slug_mentioned, vec![a2.clone()]);
        assert_eq!(slug_routed, vec![a2]);
    }

    #[test]
    fn mention_router_broadcasts_for_builder_only_and_excludes_self_for_agents() {
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        let a3 = Uuid::new_v4().to_string();
        let agents_list = vec![
            test_agent(&a1, "Orion"),
            test_agent(&a2, "Ship Guard"),
            test_agent(&a3, "Discovery Architect"),
        ];
        let room = AgentGroupRoom {
            id: Uuid::new_v4().to_string(),
            name: "Triage".to_string(),
            description: String::new(),
            member_agent_ids: vec![a1.clone(), a2.clone(), a3.clone()],
            workspace_id: None,
            created_at_unix_ms: 1,
            updated_at_unix_ms: 1,
        };

        // Builder without mentions broadcasts to all members.
        let (m1, r1) = resolve_group_turn_targets(
            &room,
            &agents_list,
            "Status check everyone",
            "builder",
            "builder",
            0,
        );
        assert!(m1.is_empty());
        assert_eq!(r1, vec![a1.clone(), a2.clone(), a3.clone()]);

        // Agent without mentions produces empty routed list (prevents broadcast loops).
        let (m2, r2) = resolve_group_turn_targets(
            &room,
            &agents_list,
            "I finished scanning the diff.",
            "agent",
            &a1,
            1,
        );
        assert!(m2.is_empty());
        assert!(r2.is_empty());

        // Agent mentioning self and another member excludes self from routed list.
        let (m3, r3) = resolve_group_turn_targets(
            &room,
            &agents_list,
            "@Orion handing off to @ship-guard",
            "agent",
            &a1,
            1,
        );
        assert_eq!(m3, vec![a1, a2.clone()]);
        assert_eq!(r3, vec![a2]);
    }

    #[test]
    fn mention_router_enforces_loop_guard_at_turn_depth_three() {
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        let agents_list = vec![test_agent(&a1, "Orion"), test_agent(&a2, "Ship Guard")];
        let room = AgentGroupRoom {
            id: Uuid::new_v4().to_string(),
            name: "Loop Guard".to_string(),
            description: String::new(),
            member_agent_ids: vec![a1.clone(), a2.clone()],
            workspace_id: None,
            created_at_unix_ms: 1,
            updated_at_unix_ms: 1,
        };

        let (m_depth_2, r_depth_2) = resolve_group_turn_targets(
            &room,
            &agents_list,
            "@ship-guard please verify",
            "agent",
            &a1,
            2,
        );
        assert_eq!(m_depth_2, vec![a2.clone()]);
        assert_eq!(r_depth_2, vec![a2.clone()]);

        let (m_depth_3, r_depth_3) = resolve_group_turn_targets(
            &room,
            &agents_list,
            "@ship-guard ping again",
            "agent",
            &a1,
            3,
        );
        assert_eq!(m_depth_3, vec![a2]);
        assert!(r_depth_3.is_empty());
    }

    #[test]
    fn post_message_persists_history_and_isolated_routing_receipt() {
        let root = temp_root();
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        let agents_list = vec![test_agent(&a1, "Orion"), test_agent(&a2, "Ship Guard")];

        let room = create_agent_group_at(
            &root,
            &agents_list,
            "Deploy Sync",
            "Ship check",
            vec![a1.clone(), a2.clone()],
            None,
        )
        .unwrap();

        let post1 = post_agent_group_message_at(
            &root,
            &agents_list,
            &room.id,
            "Kick off @ship-guard",
            "builder",
            None,
            None,
            Vec::new(),
            0,
        )
        .unwrap();
        assert_eq!(post1.message.mentioned_agent_ids, vec![a2.clone()]);
        assert_eq!(post1.routed_agent_ids, vec![a2.clone()]);
        assert_eq!(post1.message.audience, vec![a2.clone()]);

        // Depth 3 halts routing even with explicit replyAudience or @mention.
        let post2 = post_agent_group_message_at(
            &root,
            &agents_list,
            &room.id,
            "@Orion final note",
            "agent",
            Some(&a2),
            None,
            vec![a1.clone()],
            3,
        )
        .unwrap();
        assert!(post2.routed_agent_ids.is_empty());

        let loaded = load_agent_group_messages_at(&root, &room.id).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].body, "Kick off @ship-guard");
        assert_eq!(loaded[1].turn_depth, 3);

        let receipt_raw = fs::read_to_string(group_routing_path(&root, &room.id)).unwrap();
        let receipts: Vec<AgentGroupRoutingReceipt> = serde_json::from_str(&receipt_raw).unwrap();
        assert_eq!(receipts.len(), 2);
        assert!(!receipts[0].halted_by_loop_guard);
        assert!(receipts[1].halted_by_loop_guard);
        assert!(receipts[1].routed_agent_ids.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn tauri_commands_roundtrip_group_lifecycle() {
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        {
            let mut list = agents().lock().unwrap();
            list.push(test_agent(&a1, "Cmd Alpha"));
            list.push(test_agent(&a2, "Cmd Beta"));
        }

        let created = create_agent_group(json!({
            "request": {
                "name": "Cmd Group",
                "description": "Command test",
                "memberAgentIds": [a1.clone(), a2.clone()]
            }
        }))
        .expect("create_agent_group command should succeed");

        let listed = list_agent_groups(None).expect("list_agent_groups should succeed");
        assert!(listed.iter().any(|r| r.id == created.id));

        let posted = post_agent_group_message(json!({
            "request": {
                "groupId": created.id,
                "body": "Hello @cmd-beta"
            }
        }))
        .expect("post_agent_group_message should succeed");
        assert_eq!(posted.routed_agent_ids, vec![a2.clone()]);

        let messages = load_agent_group_messages(json!({
            "request": { "groupId": created.id }
        }))
        .expect("load_agent_group_messages should succeed");
        assert_eq!(messages.len(), 1);

        let updated = update_agent_group(json!({
            "request": {
                "groupId": created.id,
                "name": "Cmd Group Updated",
                "memberAgentIds": [a1.clone(), a2.clone()]
            }
        }))
        .expect("update_agent_group should succeed");
        assert_eq!(updated.name, "Cmd Group Updated");

        let deleted = delete_agent_group(json!({
            "request": { "groupId": created.id }
        }))
        .expect("delete_agent_group should succeed");
        assert_eq!(deleted["deleted"], json!(true));

        agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != a1 && a.id != a2);
    }

    #[test]
    fn build_group_room_turn_prompt_includes_roster_last_12_messages_and_depth_guidance() {
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        let mut p1 = test_agent(&a1, "Orion");
        p1.engine = "antigravity".to_string();
        let mut p2 = test_agent(&a2, "Ship Guard");
        p2.engine = "claude-code".to_string();
        let members = vec![p1.clone(), p2.clone()];

        let room = AgentGroupRoom {
            id: Uuid::new_v4().to_string(),
            name: "Release Council".to_string(),
            description: "Coordinate final ship checks".to_string(),
            member_agent_ids: vec![a1.clone(), a2.clone()],
            workspace_id: None,
            created_at_unix_ms: 1,
            updated_at_unix_ms: 1,
        };

        let messages: Vec<AgentGroupMessage> = (1..=15)
            .map(|idx| AgentGroupMessage {
                id: format!("m-{idx}"),
                group_id: room.id.clone(),
                sender_kind: "builder".to_string(),
                sender_id: "builder".to_string(),
                sender_name: "Builder".to_string(),
                body: format!("message-{idx:02}"),
                mentioned_agent_ids: Vec::new(),
                audience: Vec::new(),
                turn_depth: 0,
                created_at_unix_ms: idx as i64,
            })
            .collect();

        let prompt = build_group_room_turn_prompt(&room, &p2, &members, &messages, 3);
        assert!(prompt.contains("Group Room: Release Council"));
        assert!(prompt.contains("Room Charter: Coordinate final ship checks"));
        assert!(prompt.contains("- Orion [antigravity] (@Orion)"));
        assert!(prompt.contains("- Ship Guard (you) [claude-code] (@\"Ship Guard\")"));
        assert!(!prompt.contains("message-01"));
        assert!(!prompt.contains("message-03"));
        assert!(prompt.contains("message-04"));
        assert!(prompt.contains("message-15"));
        assert!(prompt.contains("Respond concisely as Ship Guard"));
        assert!(prompt.contains("Group turn depth: 3/3"));
        assert!(prompt.contains("final automatic hop"));
    }

    #[test]
    fn should_dispatch_group_turn_respects_opt_out_and_max_depth() {
        let _estop_guard = crate::estop::EstopTestGuard::acquire();
        let _ = crate::estop::resume_estop_inner();
        let routed = vec![Uuid::new_v4().to_string()];
        assert!(should_dispatch_group_turn(&routed, 0, true));
        assert!(should_dispatch_group_turn(&routed, 2, true));
        assert!(!should_dispatch_group_turn(&routed, 3, true));
        assert!(!should_dispatch_group_turn(&routed, 0, false));
        assert!(!should_dispatch_group_turn(&[], 0, true));
    }

    #[test]
    fn should_dispatch_group_turn_blocks_when_estop_active() {
        let _estop_guard = crate::estop::EstopTestGuard::acquire();
        let routed = vec![Uuid::new_v4().to_string()];

        let _ = crate::estop::resume_estop_inner();
        assert!(should_dispatch_group_turn(&routed, 0, true));

        let _ = crate::estop::activate_estop_inner(
            Some("Emergency pause".to_string()),
            Some("test".to_string()),
        );
        assert!(!should_dispatch_group_turn(&routed, 0, true));

        let _ = crate::estop::resume_estop_inner();
        assert!(should_dispatch_group_turn(&routed, 0, true));
    }

    #[test]
    fn post_agent_group_message_dispatch_false_persists_without_spawning() {
        let a1 = Uuid::new_v4().to_string();
        let a2 = Uuid::new_v4().to_string();
        {
            let mut list = agents().lock().unwrap();
            list.push(test_agent(&a1, "Opt Alpha"));
            list.push(test_agent(&a2, "Opt Beta"));
        }

        let created = create_agent_group(json!({
            "request": {
                "name": "Opt Out Group",
                "description": "Verify dispatch: false",
                "memberAgentIds": [a1.clone(), a2.clone()]
            }
        }))
        .expect("create_agent_group should succeed");

        let posted = post_agent_group_message(json!({
            "request": {
                "groupId": created.id,
                "body": "Ping @opt-beta",
                "dispatch": false
            }
        }))
        .expect("post with dispatch=false should succeed");
        assert_eq!(posted.routed_agent_ids, vec![a2.clone()]);
        assert_eq!(posted.message.body, "Ping @opt-beta");

        let _ = delete_agent_group(json!({
            "request": { "groupId": created.id }
        }));
        agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != a1 && a.id != a2);
    }
}
