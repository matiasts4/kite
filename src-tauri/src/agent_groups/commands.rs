use super::delivery::{
    current_agents_snapshot, emit_group_room_updated, should_dispatch_group_turn,
    spawn_group_room_dispatch_with_origin,
};
use super::store::{
    create_agent_group_with_mode_at, delete_agent_group_at, list_agent_groups_at,
    load_agent_group_messages_at, post_agent_group_message_at, stop_agent_group_cascade_at,
    update_agent_group_with_mode_at,
};
use super::types::{AgentGroupMessage, AgentGroupPostResult, AgentGroupRoom};
use crate::agent_mind::types::AgentMindError;
use crate::agent_mind::utils::{agents_root, request_body};
use serde_json::{json, Value};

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

pub(crate) fn list_agent_groups_sync(request: Option<Value>) -> Result<Vec<AgentGroupRoom>, AgentMindError> {
    let req = request.as_ref().map(request_body);
    let workspace_id = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str);
    list_agent_groups_at(&agents_root(), workspace_id)
}

#[tauri::command]
pub async fn list_agent_groups(request: Option<Value>) -> Result<Vec<AgentGroupRoom>, AgentMindError> {
    tauri::async_runtime::spawn_blocking(move || list_agent_groups_sync(request))
        .await
        .map_err(|e| AgentMindError::new("task_join_error", &format!("task join error: {e}")))?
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
    let reply_mode = req
        .get("replyMode")
        .or_else(|| req.get("reply_mode"))
        .and_then(Value::as_str);
    let all_agents = current_agents_snapshot()?;
    create_agent_group_with_mode_at(
        &agents_root(),
        &all_agents,
        name,
        description,
        member_agent_ids,
        workspace_id,
        reply_mode,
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
    let reply_mode = req
        .get("replyMode")
        .or_else(|| req.get("reply_mode"))
        .and_then(Value::as_str);
    let all_agents = current_agents_snapshot()?;
    update_agent_group_with_mode_at(
        &agents_root(),
        &all_agents,
        group_id,
        name,
        description,
        member_agent_ids,
        workspace_id,
        reply_mode,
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

pub(crate) fn load_agent_group_messages_sync(request: Value) -> Result<Vec<AgentGroupMessage>, AgentMindError> {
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
pub async fn load_agent_group_messages(request: Value) -> Result<Vec<AgentGroupMessage>, AgentMindError> {
    tauri::async_runtime::spawn_blocking(move || load_agent_group_messages_sync(request))
        .await
        .map_err(|e| AgentMindError::new("task_join_error", &format!("task join error: {e}")))?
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
        spawn_group_room_dispatch_with_origin(
            root,
            result.message.group_id.clone(),
            result.routed_agent_ids.clone(),
            result.message.turn_depth + 1,
            result.message.created_at_unix_ms,
        );
    }
    Ok(result)
}

#[tauri::command]
pub fn stop_agent_group_cascade(request: Option<Value>) -> Result<Value, String> {
    let req = request.as_ref().map(request_body);
    let group_id = req
        .and_then(|r| {
            r.get("groupId")
                .or_else(|| r.get("group_id"))
                .or_else(|| r.get("id"))
        })
        .and_then(Value::as_str)
        .unwrap_or("");
    let stopped_through_unix_ms = req
        .and_then(|r| {
            r.get("stoppedThroughUnixMs")
                .or_else(|| r.get("stopped_through_unix_ms"))
        })
        .and_then(Value::as_i64);

    let updated = stop_agent_group_cascade_at(&agents_root(), group_id, stopped_through_unix_ms)
        .map_err(|err| err.message)?;
    emit_group_room_updated(group_id, &[], None, None);

    Ok(json!({
        "stopped": true,
        "groupId": updated.id,
        "stoppedThroughUnixMs": updated.stopped_through_unix_ms,
        "room": updated,
    }))
}
