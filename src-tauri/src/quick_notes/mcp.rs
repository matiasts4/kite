use crate::quick_notes::store::{
    broadcast_quick_notes_changed, create_quick_note_at, delete_quick_note_at, get_quick_note_at,
    is_quick_notes_mod_installed_in, list_quick_notes_at, update_quick_note_at,
    CreateQuickNoteInput, ListQuickNotesFilter, QuickNoteStatus, UpdateQuickNoteInput,
};
use serde_json::{json, Value};
use std::path::Path;

fn mcp_result(text: String, is_error: bool) -> Value {
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error,
    })
}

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

pub fn is_readonly_notes_allowed_action(action: &str) -> bool {
    matches!(action.trim(), "list" | "get")
}

pub fn call_kite_notes_at(
    roaming_dir: &Path,
    args: &Value,
    policy: &str,
    caller_agent_id: Option<&str>,
    readonly_role: bool,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");

    if readonly_role && !is_readonly_notes_allowed_action(action) {
        return mcp_result(
            format!("Permission denied: read-only role cannot execute kite_notes action='{action}'."),
            true,
        );
    }

    if policy.eq_ignore_ascii_case("deny") {
        return mcp_result("Permission denied: kite_notes is denied for this agent.".to_string(), true);
    }

    let mut payload = args.as_object().cloned().unwrap_or_default();
    if action == "create" && !payload.contains_key("source") {
        payload.insert("source".to_string(), Value::String("agent".to_string()));
    }
    if action == "update"
        && !payload.contains_key("linkedAgentId")
        && !payload.contains_key("linked_agent_id")
    {
        if let Some(agent_id) = caller_agent_id.map(str::trim).filter(|s| !s.is_empty()) {
            payload.insert(
                "linkedAgentId".to_string(),
                Value::String(agent_id.to_string()),
            );
        }
    }
    let req = Value::Object(payload);

    let res = match action {
        "list" => {
            let status = str_field(&req, "status", "status")
                .map(|raw| {
                    QuickNoteStatus::parse(&raw).ok_or_else(|| {
                        format!(
                            "Invalid quick note status '{raw}'. Expected: open, investigating, suggested, done, archived."
                        )
                    })
                })
                .transpose();
            match status {
                Err(e) => Err(e),
                Ok(parsed_status) => {
                    let (notes, counts) = list_quick_notes_at(
                        roaming_dir,
                        &ListQuickNotesFilter {
                            workspace_id: str_field(&req, "workspaceId", "workspace_id"),
                            include_global: req
                                .get("includeGlobal")
                                .or_else(|| req.get("include_global"))
                                .and_then(Value::as_bool)
                                .unwrap_or(true),
                            status: parsed_status,
                            target_agent: str_field(&req, "targetAgent", "target_agent"),
                            include_archived: req
                                .get("includeArchived")
                                .or_else(|| req.get("include_archived"))
                                .and_then(Value::as_bool)
                                .unwrap_or(false),
                            limit: req.get("limit").and_then(Value::as_u64).map(|n| n as usize),
                        },
                    );
                    Ok(json!({
                        "modInstalled": is_quick_notes_mod_installed_in(roaming_dir),
                        "notes": notes,
                        "counts": counts,
                    }))
                }
            }
        }
        "get" => {
            let id = str_field(&req, "id", "note_id")
                .or_else(|| str_field(&req, "noteId", "id"))
                .unwrap_or_default();
            if id.is_empty() {
                Err("kite_notes action='get' requires non-empty 'id'.".to_string())
            } else {
                match get_quick_note_at(roaming_dir, &id) {
                    Some(note) => Ok(json!({ "note": note })),
                    None => Err(format!("Quick note '{id}' not found.")),
                }
            }
        }
        "create" => create_quick_note_at(
            roaming_dir,
            CreateQuickNoteInput {
                text: str_field(&req, "text", "text").unwrap_or_default(),
                title: str_field(&req, "title", "title"),
                workspace_id: str_field(&req, "workspaceId", "workspace_id"),
                target_agent: str_field(&req, "targetAgent", "target_agent"),
                source: str_field(&req, "source", "source"),
            },
        )
        .map(|note| {
            broadcast_quick_notes_changed("created", Some(&note.id));
            json!({ "note": note })
        }),
        "update" => {
            let id = str_field(&req, "id", "note_id")
                .or_else(|| str_field(&req, "noteId", "id"))
                .unwrap_or_default();
            let status = str_field(&req, "status", "status")
                .map(|raw| {
                    QuickNoteStatus::parse(&raw).ok_or_else(|| {
                        format!(
                            "Invalid quick note status '{raw}'. Expected: open, investigating, suggested, done, archived."
                        )
                    })
                })
                .transpose();
            match status {
                Err(e) => Err(e),
                Ok(parsed_status) => update_quick_note_at(
                    roaming_dir,
                    &id,
                    UpdateQuickNoteInput {
                        title: req.get("title").and_then(Value::as_str).map(str::to_string),
                        text: req.get("text").and_then(Value::as_str).map(str::to_string),
                        workspace_id: opt_clearable_field(&req, "workspaceId", "workspace_id"),
                        target_agent: opt_clearable_field(&req, "targetAgent", "target_agent"),
                        status: parsed_status,
                        linked_suggestion_id: opt_clearable_field(
                            &req,
                            "linkedSuggestionId",
                            "linked_suggestion_id",
                        ),
                        linked_agent_id: opt_clearable_field(
                            &req,
                            "linkedAgentId",
                            "linked_agent_id",
                        ),
                        linked_campaign_id: opt_clearable_field(
                            &req,
                            "linkedCampaignId",
                            "linked_campaign_id",
                        ),
                        linked_thread_id: opt_clearable_field(
                            &req,
                            "linkedThreadId",
                            "linked_thread_id",
                        ),
                        agent_feedback: opt_clearable_field(
                            &req,
                            "agentFeedback",
                            "agent_feedback",
                        ),
                    },
                )
                .map(|note| {
                    broadcast_quick_notes_changed("updated", Some(&note.id));
                    json!({ "note": note })
                }),
            }
        }
        "delete" => {
            let id = str_field(&req, "id", "note_id")
                .or_else(|| str_field(&req, "noteId", "id"))
                .unwrap_or_default();
            delete_quick_note_at(roaming_dir, &id).map(|deleted| {
                if deleted {
                    broadcast_quick_notes_changed("deleted", Some(&id));
                }
                json!({ "deleted": deleted, "id": id })
            })
        }
        other => Err(format!(
            "Unknown kite_notes action '{other}'. Expected: list, get, create, update, delete."
        )),
    };

    match res {
        Ok(val) => mcp_result(val.to_string(), false),
        Err(msg) => mcp_result(msg, true),
    }
}
