use crate::agent_mind::home::{
    compute_agent_mind_turn_delta_at, delete_agent_memory_topic_at, forget_memory_fact_at,
    list_agent_memory_topics_at, load_agent_soul_at, read_agent_memory_topic_at,
    write_agent_memory_topic_at, write_agent_soul_at, MAX_MEMORY_TOPICS, MAX_TOPIC_BYTES,
};
use crate::agent_mind::learning::{
    emit_agent_learning_updated, get_agent_learning_summary_at,
    list_agent_learnings_with_workspaces_at, now_unix_ms, resolve_agent_bound_workspace_ids,
    review_agent_learning_at, sync_odd_learnings_in_roots_at,
};
use crate::agent_mind::memory::{
    find_similar_memory_entries, load_agent_mind_at, memory_path, resolve_agent_workspace_roots,
    sync_agent_instructions, update_memory_meta_at, write_agent_memory_at,
};
use crate::agent_mind::skills::{
    agent_skills_dir, capture_skill_from_chat_at, discover_available_skills_at,
    list_archived_skills_at, load_agent_skill_at, remove_agent_skill_at,
    restore_archived_skill_at, rollback_skill_ledger_entry_at, run_agent_skill_curator_at,
    set_agent_skill_enabled_at, set_skill_flags_at, validate_linked_skill_ref,
    write_agent_skill_at,
};
use crate::agent_mind::starters::{install_agent_starter_at, starter_summaries};
use crate::agent_mind::types::AgentMindError;
use crate::agent_mind::utils::{
    agents_root, request_body, require_confirmation, require_known_agent,
};
use serde_json::{json, Value};
use std::path::PathBuf;

#[tauri::command]
pub fn load_agent_mind(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req.get("agentId").and_then(|value| value.as_str()).unwrap_or("");
    require_known_agent(agent_id)?;
    load_agent_mind_at(&agents_root(), agent_id)
}

#[tauri::command]
pub fn write_agent_memory(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req.get("agentId").and_then(|value| value.as_str()).unwrap_or("");
    require_known_agent(agent_id)?;
    let target = req.get("target").and_then(|value| value.as_str()).unwrap_or("");
    let text = req.get("text").and_then(|value| value.as_str()).unwrap_or("");
    let edit_kind = req.get("editKind").and_then(|value| value.as_str()).unwrap_or("");
    let expected = req.get("expectedRevision").and_then(|value| value.as_str());
    write_agent_memory_at(&agents_root(), agent_id, target, text, edit_kind, expected)
}

#[tauri::command]
pub fn load_agent_skill(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req.get("agentId").and_then(|value| value.as_str()).unwrap_or("");
    let skill_id = req.get("skillId").and_then(|value| value.as_str()).unwrap_or("");
    require_known_agent(agent_id)?;
    load_agent_skill_at(&agents_root(), agent_id, skill_id)
}

#[tauri::command]
pub fn write_agent_skill(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req.get("agentId").and_then(|value| value.as_str()).unwrap_or("");
    let skill_id = req.get("skillId").and_then(|value| value.as_str()).unwrap_or("");
    let source = req.get("source").and_then(|value| value.as_str()).unwrap_or("");
    let expected = req.get("expectedRevision").and_then(|value| value.as_str());
    require_known_agent(agent_id)?;
    write_agent_skill_at(&agents_root(), agent_id, skill_id, source, expected)
}

#[tauri::command]
pub fn remove_agent_skill(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req.get("agentId").and_then(|value| value.as_str()).unwrap_or("");
    let skill_id = req.get("skillId").and_then(|value| value.as_str()).unwrap_or("");
    let expected = req
        .get("expectedRevision")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    require_known_agent(agent_id)?;
    remove_agent_skill_at(&agents_root(), agent_id, skill_id, expected)
}

#[tauri::command]
pub fn set_agent_skill_enabled(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req.get("agentId").and_then(|value| value.as_str()).unwrap_or("");
    let skill_id = req.get("skillId").and_then(|value| value.as_str()).unwrap_or("");
    let enabled = req.get("enabled").and_then(|value| value.as_bool()).unwrap_or(true);
    require_known_agent(agent_id)?;
    set_agent_skill_enabled_at(&agents_root(), agent_id, skill_id, enabled)
}

#[tauri::command]
pub fn list_agent_starters(request: Value) -> Vec<Value> {
    let _req = request_body(&request);
    starter_summaries()
}

#[tauri::command]
pub fn install_agent_starter(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req.get("agentId").and_then(|value| value.as_str()).unwrap_or("");
    let starter_id = req.get("starterId").and_then(|value| value.as_str()).unwrap_or("");
    require_known_agent(agent_id)?;
    install_agent_starter_at(&agents_root(), agent_id, starter_id)
}

#[tauri::command]
pub fn update_agent_memory_meta(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req.get("agentId").and_then(|v| v.as_str()).unwrap_or("");
    require_known_agent(agent_id)?;
    let entry_text = req.get("entryText").and_then(|v| v.as_str()).unwrap_or("");
    let action = req.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let map = update_memory_meta_at(&agents_root(), agent_id, entry_text, action, now)?;
    Ok(json!({ "agentId": agent_id, "memoryMeta": map }))
}

#[tauri::command]
pub fn check_memory_duplicate(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req.get("agentId").and_then(|v| v.as_str()).unwrap_or("");
    require_known_agent(agent_id)?;
    let target = req.get("target").and_then(|v| v.as_str()).unwrap_or("memory");
    let candidate = req.get("candidate").and_then(|v| v.as_str()).unwrap_or("");
    let threshold = req
        .get("threshold")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.85)
        .clamp(0.1, 1.0);
    let root = agents_root();
    let path = memory_path(&root, agent_id, target)?;
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let hits: Vec<Value> = find_similar_memory_entries(&existing, candidate, threshold)
        .into_iter()
        .map(|(index, entry, similarity)| {
            json!({ "index": index, "entry": entry, "similarity": similarity })
        })
        .collect();
    Ok(json!({ "isDuplicate": !hits.is_empty(), "matches": hits }))
}

fn resolve_discovery_workspace_root(
    workspace_id: Option<&str>,
    agent_id: Option<&str>,
) -> Option<PathBuf> {
    if let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
        return crate::persist::workspace_path(ws_id)
            .map(PathBuf::from)
            .filter(|p| p.is_dir());
    }
    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        let agent_opt = crate::persist::agents()
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|a| a.id == aid).cloned());
        let roots = crate::agent_mind::memory::resolve_agent_workspace_roots(agent_opt.as_ref(), aid);
        if let Some(first) = roots.into_iter().next() {
            return Some(first);
        }
    }
    let mut workspaces = crate::persist::workspaces()
        .lock()
        .map(|w| w.clone())
        .unwrap_or_default();
    workspaces.sort_by(|a, b| b.last_opened_at_unix_ms.cmp(&a.last_opened_at_unix_ms));
    for ws in workspaces {
        if let Some(path) = crate::persist::workspace_path(&ws.id) {
            let pb = PathBuf::from(path);
            if pb.is_dir() {
                return Some(pb);
            }
        }
    }
    None
}

#[tauri::command]
pub fn list_discoverable_skills(request: Option<Value>) -> Result<Value, AgentMindError> {
    let req = request.as_ref().map(request_body);
    let workspace_id = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str);
    let agent_id = req
        .and_then(|r| r.get("agentId").or_else(|| r.get("agent_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let workspace_root = resolve_discovery_workspace_root(workspace_id, agent_id);
    let home = crate::chat::utils::user_home_dir();
    let skills = discover_available_skills_at(workspace_root.as_deref(), &home);
    let linked_skill_refs = agent_id
        .map(crate::persist::get_agent_linked_skill_refs)
        .unwrap_or_default();

    Ok(json!({
        "skills": skills,
        "workspaceRoot": workspace_root.map(|p| p.to_string_lossy().to_string()),
        "linkedSkillRefs": linked_skill_refs,
    }))
}

#[tauri::command]
pub fn set_agent_linked_skills(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;

    let raw_refs = req
        .get("linkedSkillRefs")
        .or_else(|| req.get("linked_skill_refs"))
        .and_then(Value::as_array)
        .ok_or_else(|| {
            AgentMindError::new("agent_data_failed", "linkedSkillRefs array is required.")
        })?;

    let mut clean_refs: Vec<String> = Vec::new();
    for item in raw_refs {
        let Some(raw) = item.as_str() else {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Each linked skill reference must be a string.",
            ));
        };
        let validated = validate_linked_skill_ref(raw)?;
        if !clean_refs.iter().any(|existing| existing == &validated) {
            clean_refs.push(validated);
        }
    }

    crate::persist::set_agent_linked_skill_refs(agent_id, &clean_refs)
        .map_err(|msg| AgentMindError::new("agent_data_failed", &msg))?;
    let root = agents_root();
    let _ = sync_agent_instructions(&root, agent_id);
    load_agent_mind_at(&root, agent_id)
}

#[tauri::command]
pub fn capture_agent_skill_from_chat(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;

    let name = req.get("name").and_then(Value::as_str).unwrap_or("");
    let description = req.get("description").and_then(Value::as_str).unwrap_or("");
    let messages = req
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let manual_only = req
        .get("manualOnly")
        .or_else(|| req.get("manual_only"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    capture_skill_from_chat_at(
        &agents_root(),
        agent_id,
        name,
        description,
        &messages,
        manual_only,
    )
}

#[tauri::command]
pub fn load_agent_soul(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    load_agent_soul_at(&agents_root(), agent_id)
}

#[tauri::command]
pub fn write_agent_soul(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let soul = req
        .get("soul")
        .or_else(|| req.get("content"))
        .or_else(|| req.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let expected = req
        .get("expectedRevision")
        .or_else(|| req.get("expected_revision"))
        .and_then(Value::as_str);
    write_agent_soul_at(&agents_root(), agent_id, soul, expected)
}

#[tauri::command]
pub fn list_agent_memory_topics(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let topics = list_agent_memory_topics_at(&agents_root(), agent_id)?;
    Ok(json!({
        "schemaVersion": 1,
        "agentId": agent_id,
        "topics": topics,
        "maxTopics": MAX_MEMORY_TOPICS,
        "maxTopicBytes": MAX_TOPIC_BYTES,
    }))
}

#[tauri::command]
pub fn read_agent_memory_topic(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let slug = req
        .get("slug")
        .or_else(|| req.get("topic"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let doc = read_agent_memory_topic_at(&agents_root(), agent_id, slug)?;
    serde_json::to_value(doc).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize memory topic.")
    })
}

#[tauri::command]
pub fn write_agent_memory_topic(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let slug = req
        .get("slug")
        .or_else(|| req.get("topic"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let content = req
        .get("content")
        .or_else(|| req.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let expected = req
        .get("expectedRevision")
        .or_else(|| req.get("expected_revision"))
        .and_then(Value::as_str);
    let doc = write_agent_memory_topic_at(&agents_root(), agent_id, slug, content, expected)?;
    serde_json::to_value(doc).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize memory topic.")
    })
}

#[tauri::command]
pub fn delete_agent_memory_topic(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let slug = req
        .get("slug")
        .or_else(|| req.get("topic"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let expected = req
        .get("expectedRevision")
        .or_else(|| req.get("expected_revision"))
        .and_then(Value::as_str);
    delete_agent_memory_topic_at(&agents_root(), agent_id, slug, expected)
}

#[tauri::command]
pub fn forget_agent_memory_fact(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    require_confirmation(req)?;
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let fact_query = req
        .get("factQuery")
        .or_else(|| req.get("fact_query"))
        .or_else(|| req.get("query"))
        .or_else(|| req.get("fact"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let res = forget_memory_fact_at(&agents_root(), agent_id, fact_query)?;
    serde_json::to_value(res).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize forget result.")
    })
}

#[tauri::command]
pub fn compute_agent_mind_turn_delta(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let record_snapshot = req
        .get("recordSnapshot")
        .or_else(|| req.get("record_snapshot"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let delta = compute_agent_mind_turn_delta_at(&agents_root(), agent_id, record_snapshot)?;
    serde_json::to_value(delta).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize turn delta.")
    })
}

#[tauri::command]
pub fn list_agent_learnings(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let bound_ws_ids = resolve_agent_bound_workspace_ids(agent_id);
    let (entries, summary) =
        list_agent_learnings_with_workspaces_at(&agents_root(), agent_id, &bound_ws_ids)?;
    Ok(json!({
        "schemaVersion": 1,
        "agentId": agent_id,
        "entries": entries,
        "summary": summary,
    }))
}

#[tauri::command]
pub fn sync_agent_odd_learnings(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let force = req.get("force").and_then(Value::as_bool).unwrap_or(false);
    let workspace_id = req
        .get("workspaceId")
        .or_else(|| req.get("workspace_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut workspace_roots = Vec::new();
    if let Some(ws_id) = workspace_id {
        if let Some(path) = crate::persist::workspace_path(ws_id) {
            let pb = PathBuf::from(path);
            if pb.is_dir() {
                workspace_roots.push(pb);
            }
        } else {
            let pb = PathBuf::from(ws_id);
            if pb.is_dir() {
                workspace_roots.push(pb);
            }
        }
    }
    if workspace_roots.is_empty() {
        let agent_opt = crate::persist::agents()
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned());
        workspace_roots = resolve_agent_workspace_roots(agent_opt.as_ref(), agent_id);
    }

    let root = agents_root();
    let report = sync_odd_learnings_in_roots_at(&root, agent_id, &workspace_roots, force)?;
    if report.added_count > 0 || report.updated_count > 0 {
        let _ = sync_agent_instructions(&root, agent_id);
    }
    let bound_ws_ids = resolve_agent_bound_workspace_ids(agent_id);
    let (entries, summary) =
        list_agent_learnings_with_workspaces_at(&root, agent_id, &bound_ws_ids)?;
    if report.added_count > 0 || report.updated_count > 0 {
        emit_agent_learning_updated(agent_id, &summary);
    }
    Ok(json!({
        "schemaVersion": 1,
        "agentId": agent_id,
        "syncedFiles": report.synced_files,
        "skippedFiles": report.skipped_files,
        "addedCount": report.added_count,
        "updatedCount": report.updated_count,
        "entries": entries,
        "summary": summary,
    }))
}

#[tauri::command]
pub fn review_agent_learning(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let learning_id = req
        .get("learningId")
        .or_else(|| req.get("learning_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let action = req
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("");
    let bound_ws_ids = resolve_agent_bound_workspace_ids(agent_id);
    let (entry, summary) = review_agent_learning_at(
        &agents_root(),
        agent_id,
        learning_id,
        action,
        &bound_ws_ids,
        now_unix_ms(),
    )?;
    emit_agent_learning_updated(agent_id, &summary);
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "entry": entry,
        "summary": summary,
    }))
}

#[tauri::command]
pub fn get_agent_learning_summary(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let bound_ws_ids = resolve_agent_bound_workspace_ids(agent_id);
    let summary = get_agent_learning_summary_at(&agents_root(), agent_id, &bound_ws_ids)?;
    serde_json::to_value(summary).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize learning summary.")
    })
}

#[tauri::command]
pub fn get_agent_prompt_footprint(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let fp = crate::agent_mind::memory::measure_agent_prompt_footprint_at(&agents_root(), agent_id)?;
    serde_json::to_value(fp).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize prompt footprint.")
    })
}

#[tauri::command]
pub fn list_agent_pending_writes(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let status = req.get("status").and_then(Value::as_str);
    let entries = crate::agent_mind::pending_writes::list_pending_writes_at(
        &agents_root(),
        agent_id,
        status,
    )?;
    let pending_count = entries.iter().filter(|e| e.status == "pending").count();
    Ok(json!({
        "agentId": agent_id,
        "entries": entries,
        "pendingCount": pending_count,
    }))
}

#[tauri::command]
pub fn approve_agent_pending_write(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let write_id = req
        .get("writeId")
        .or_else(|| req.get("write_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let entry = crate::agent_mind::pending_writes::approve_pending_write_at(
        &agents_root(),
        agent_id,
        write_id,
    )?;
    Ok(json!({ "ok": true, "entry": entry }))
}

#[tauri::command]
pub fn reject_agent_pending_write(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let write_id = req
        .get("writeId")
        .or_else(|| req.get("write_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let entry = crate::agent_mind::pending_writes::reject_pending_write_at(
        &agents_root(),
        agent_id,
        write_id,
    )?;
    Ok(json!({ "ok": true, "entry": entry }))
}

#[tauri::command]
pub fn batch_review_agent_pending_writes(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let approve = req.get("approve").and_then(Value::as_bool).unwrap_or(true);
    let ids: Vec<String> = req
        .get("ids")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    crate::agent_mind::pending_writes::batch_review_pending_writes_at(
        &agents_root(),
        agent_id,
        &ids,
        approve,
    )
}

#[tauri::command]
pub fn list_skill_ledger(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let skill_id = req
        .get("skillId")
        .or_else(|| req.get("skill_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let limit = req
        .get("limit")
        .and_then(Value::as_u64)
        .map(|n| n.clamp(1, 200) as usize)
        .unwrap_or(50);
    let entries = kite_ctx::list_skill_ledger(&agent_skills_dir(&agents_root(), agent_id), skill_id, limit)
        .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;
    Ok(json!({
        "agentId": agent_id,
        "skillId": skill_id,
        "entries": entries,
    }))
}

#[tauri::command]
pub fn diff_skill_ledger_entry(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let entry_id = req
        .get("entryId")
        .or_else(|| req.get("entry_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let diff = kite_ctx::diff_ledger_entry(&agent_skills_dir(&agents_root(), agent_id), entry_id)
        .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;
    serde_json::to_value(diff)
        .map_err(|_| AgentMindError::new("agent_data_failed", "Could not serialize skill diff."))
}

#[tauri::command]
pub fn rollback_skill_ledger_entry(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let entry_id = req
        .get("entryId")
        .or_else(|| req.get("entry_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let mode = match req
        .get("mode")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("revert_entry_change")
    {
        "restore_entry_snapshot" | "snapshot" => kite_ctx::RollbackMode::RestoreEntrySnapshot,
        _ => kite_ctx::RollbackMode::RevertEntryChange,
    };
    rollback_skill_ledger_entry_at(&agents_root(), agent_id, entry_id, mode, "user")
}

#[tauri::command]
pub fn set_agent_skill_flags(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let skill_id = req
        .get("skillId")
        .or_else(|| req.get("skill_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let locked = req.get("locked").and_then(Value::as_bool);
    let pinned = req.get("pinned").and_then(Value::as_bool);
    let always_inline = req
        .get("alwaysInline")
        .or_else(|| req.get("always_inline"))
        .and_then(Value::as_bool);
    let state = req.get("state").and_then(Value::as_str);
    let skill = set_skill_flags_at(
        &agents_root(),
        agent_id,
        skill_id,
        locked,
        pinned,
        always_inline,
        state,
    )?;
    Ok(json!({ "ok": true, "agentId": agent_id, "skill": skill }))
}

#[tauri::command]
pub fn list_archived_skills(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let skills = list_archived_skills_at(&agents_root(), agent_id)?;
    Ok(json!({ "agentId": agent_id, "skills": skills }))
}

#[tauri::command]
pub fn restore_archived_skill(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let skill_id = req
        .get("skillId")
        .or_else(|| req.get("skill_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    restore_archived_skill_at(&agents_root(), agent_id, skill_id, "user")
}

#[tauri::command]
pub fn scan_agent_skill_guard(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let skill_id = req
        .get("skillId")
        .or_else(|| req.get("skill_id"))
        .and_then(Value::as_str)
        .unwrap_or("skill-draft")
        .trim();
    let content = req.get("content").and_then(Value::as_str).unwrap_or("");
    let report = kite_ctx::scan_skill_source(skill_id, content);
    serde_json::to_value(report).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize skill guard report.")
    })
}

#[tauri::command]
pub fn run_agent_skill_curator(request: Value) -> Result<Value, AgentMindError> {
    let req = request_body(&request);
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    require_known_agent(agent_id)?;
    let dry_run = req
        .get("dryRun")
        .or_else(|| req.get("dry_run"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let force = req.get("force").and_then(Value::as_bool).unwrap_or(false);
    let report = run_agent_skill_curator_at(&agents_root(), agent_id, dry_run, force)?;
    serde_json::to_value(report).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize curator report.")
    })
}
