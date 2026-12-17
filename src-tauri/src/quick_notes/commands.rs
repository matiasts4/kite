use crate::persist::body;
use crate::quick_notes::dispatch::dispatch_quick_note_to_agent_at;
use crate::quick_notes::store::{
    broadcast_quick_notes_changed, create_quick_note_at, delete_quick_note_at,
    is_quick_notes_mod_installed_in, list_quick_notes_at, update_quick_note_at,
    CreateQuickNoteInput, ListQuickNotesFilter, QuickNoteStatus, UpdateQuickNoteInput,
};
use serde_json::{json, Value};
use std::path::Path;

fn str_field(obj: &Value, camel: &str, snake: &str) -> Option<String> {
    obj.get(camel)
        .or_else(|| obj.get(snake))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn opt_clearable_field(obj: &Value, camel: &str, snake: &str) -> Option<Option<String>> {
    let val = obj.get(camel).or_else(|| obj.get(snake))?;
    if val.is_null() {
        return Some(None);
    }
    let s = val.as_str().map(str::trim).unwrap_or("");
    if s.is_empty() {
        Some(None)
    } else {
        Some(Some(s.to_string()))
    }
}

pub fn quick_notes_status_at(roaming_dir: &Path) -> Value {
    let mod_installed = is_quick_notes_mod_installed_in(roaming_dir);
    let (_, counts) = list_quick_notes_at(
        roaming_dir,
        &ListQuickNotesFilter {
            include_archived: true,
            include_global: true,
            ..Default::default()
        },
    );
    json!({
        "modInstalled": mod_installed,
        "counts": counts,
        "openCount": counts.open,
        "investigatingCount": counts.investigating,
        "suggestedCount": counts.suggested,
        "totalCount": counts.total,
    })
}

pub fn list_quick_notes_sync_at(roaming_dir: &Path, request: Option<&Value>) -> Result<Value, String> {
    let req = request.cloned().unwrap_or_else(|| json!({}));
    let status = str_field(&req, "status", "status")
        .map(|raw| {
            QuickNoteStatus::parse(&raw).ok_or_else(|| {
                format!(
                    "Invalid quick note status '{raw}'. Expected: open, investigating, suggested, done, archived."
                )
            })
        })
        .transpose()?;
    let include_global = req
        .get("includeGlobal")
        .or_else(|| req.get("include_global"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let include_archived = req
        .get("includeArchived")
        .or_else(|| req.get("include_archived"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let limit = req
        .get("limit")
        .and_then(Value::as_u64)
        .map(|n| n as usize);

    let filter = ListQuickNotesFilter {
        workspace_id: str_field(&req, "workspaceId", "workspace_id"),
        include_global,
        status,
        target_agent: str_field(&req, "targetAgent", "target_agent"),
        include_archived,
        limit,
    };
    let (notes, counts) = list_quick_notes_at(roaming_dir, &filter);
    Ok(json!({
        "modInstalled": is_quick_notes_mod_installed_in(roaming_dir),
        "notes": notes,
        "counts": counts,
    }))
}

pub fn create_quick_note_sync_at(roaming_dir: &Path, request: Option<&Value>) -> Result<Value, String> {
    let req = request.cloned().unwrap_or_else(|| json!({}));
    let text = str_field(&req, "text", "text").unwrap_or_default();
    let note = create_quick_note_at(
        roaming_dir,
        CreateQuickNoteInput {
            text,
            title: str_field(&req, "title", "title"),
            workspace_id: str_field(&req, "workspaceId", "workspace_id"),
            target_agent: str_field(&req, "targetAgent", "target_agent"),
            source: str_field(&req, "source", "source"),
        },
    )?;
    broadcast_quick_notes_changed("created", Some(&note.id));
    Ok(json!({ "note": note }))
}

pub fn update_quick_note_sync_at(roaming_dir: &Path, request: Option<&Value>) -> Result<Value, String> {
    let req = request.cloned().unwrap_or_else(|| json!({}));
    let id = str_field(&req, "id", "note_id")
        .or_else(|| str_field(&req, "noteId", "id"))
        .ok_or_else(|| "Quick note id is required.".to_string())?;
    let status = str_field(&req, "status", "status")
        .map(|raw| {
            QuickNoteStatus::parse(&raw).ok_or_else(|| {
                format!(
                    "Invalid quick note status '{raw}'. Expected: open, investigating, suggested, done, archived."
                )
            })
        })
        .transpose()?;
    let patch = UpdateQuickNoteInput {
        title: req
            .get("title")
            .and_then(Value::as_str)
            .map(str::to_string),
        text: req.get("text").and_then(Value::as_str).map(str::to_string),
        workspace_id: opt_clearable_field(&req, "workspaceId", "workspace_id"),
        target_agent: opt_clearable_field(&req, "targetAgent", "target_agent"),
        status,
        linked_suggestion_id: opt_clearable_field(
            &req,
            "linkedSuggestionId",
            "linked_suggestion_id",
        ),
        linked_agent_id: opt_clearable_field(&req, "linkedAgentId", "linked_agent_id"),
        linked_campaign_id: opt_clearable_field(&req, "linkedCampaignId", "linked_campaign_id"),
        linked_thread_id: opt_clearable_field(&req, "linkedThreadId", "linked_thread_id"),
        agent_feedback: opt_clearable_field(&req, "agentFeedback", "agent_feedback"),
    };
    let note = update_quick_note_at(roaming_dir, &id, patch)?;
    broadcast_quick_notes_changed("updated", Some(&note.id));
    Ok(json!({ "note": note }))
}

pub fn delete_quick_note_sync_at(roaming_dir: &Path, request: Option<&Value>) -> Result<Value, String> {
    let req = request.cloned().unwrap_or_else(|| json!({}));
    let id = str_field(&req, "id", "note_id")
        .or_else(|| str_field(&req, "noteId", "id"))
        .ok_or_else(|| "Quick note id is required.".to_string())?;
    let deleted = delete_quick_note_at(roaming_dir, &id)?;
    if deleted {
        broadcast_quick_notes_changed("deleted", Some(&id));
    }
    Ok(json!({ "deleted": deleted, "id": id }))
}

pub fn dispatch_quick_note_sync_at(roaming_dir: &Path, request: Option<&Value>) -> Result<Value, String> {
    let req = request.cloned().unwrap_or_else(|| json!({}));
    let id = str_field(&req, "id", "note_id")
        .or_else(|| str_field(&req, "noteId", "id"))
        .ok_or_else(|| "Quick note id is required.".to_string())?;
    let target = str_field(&req, "targetAgent", "target_agent")
        .or_else(|| str_field(&req, "agentId", "agent_id"));
    let result = dispatch_quick_note_to_agent_at(roaming_dir, &id, target.as_deref())?;
    serde_json::to_value(result).map_err(|e| format!("Failed to serialize dispatch result: {e}"))
}

#[tauri::command]
pub async fn list_quick_notes(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        list_quick_notes_sync_at(&crate::persist::roaming_app_dir(), req.as_ref())
    })
    .await
    .map_err(|e| format!("list_quick_notes task failed: {e}"))?
}

#[tauri::command]
pub async fn create_quick_note(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        create_quick_note_sync_at(&crate::persist::roaming_app_dir(), req.as_ref())
    })
    .await
    .map_err(|e| format!("create_quick_note task failed: {e}"))?
}

#[tauri::command]
pub async fn update_quick_note(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        update_quick_note_sync_at(&crate::persist::roaming_app_dir(), req.as_ref())
    })
    .await
    .map_err(|e| format!("update_quick_note task failed: {e}"))?
}

#[tauri::command]
pub async fn delete_quick_note(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        delete_quick_note_sync_at(&crate::persist::roaming_app_dir(), req.as_ref())
    })
    .await
    .map_err(|e| format!("delete_quick_note task failed: {e}"))?
}

#[tauri::command]
pub async fn dispatch_quick_note(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        dispatch_quick_note_sync_at(&crate::persist::roaming_app_dir(), req.as_ref())
    })
    .await
    .map_err(|e| format!("dispatch_quick_note task failed: {e}"))?
}
