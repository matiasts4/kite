//! CLI / wire bridge executor for `kite dispatch agent show <action> --payload <json>`.

use std::path::Path;

use serde_json::{json, Value};

/// Executes a `kite show` CLI/wire sub-action (`upsert`, `list`, `get`, `delete`, `export`),
/// resolving caller thread ID and workspace CWD and emitting live UI updates.
pub fn execute_cli_show_action(
    action: &str,
    payload_json: &str,
    caller_from: &str,
    workspace: Option<&Path>,
) -> Result<Value, String> {
    let mut payload: Value = serde_json::from_str(payload_json)
        .map_err(|e| format!("Invalid kite_show payload JSON: {e}"))?;
    let raw_caller = caller_from.trim();
    let caller_tid = if let Some(tid) = raw_caller.strip_prefix("thread:") {
        tid.trim()
    } else if !raw_caller.is_empty() && !raw_caller.contains(':') {
        raw_caller
    } else {
        ""
    };
    if let Some(obj) = payload.as_object_mut() {
        let existing_tid = obj
            .get("threadId")
            .or_else(|| obj.get("thread_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let has_real_tid =
            !existing_tid.is_empty() && !existing_tid.eq_ignore_ascii_case("default");
        if !has_real_tid {
            let tid = if caller_tid.is_empty() {
                "default"
            } else {
                caller_tid
            };
            obj.insert("threadId".to_string(), json!(tid));
        }
        if let Some(ws_dir) = workspace {
            let has_cwd = obj
                .get("cwd")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if !has_cwd {
                obj.insert("cwd".to_string(), json!(ws_dir.display().to_string()));
            }
        }
    }
    let thread_id = payload
        .get("threadId")
        .or_else(|| payload.get("thread_id"))
        .and_then(Value::as_str)
        .unwrap_or("default")
        .to_string();
    let pane_from_payload = || {
        payload
            .get("pane")
            .or_else(|| payload.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("")
    };
    match action {
        "upsert" | "" => {
            let res = super::store::upsert_view(&payload)?;
            let event_action = if res.closed {
                "close"
            } else if res.updated {
                "updated"
            } else {
                "created"
            };
            super::commands::emit_show_updated_full(
                &res.view.thread_id,
                &res.view.pane,
                event_action,
                Some(res.view.placement.as_str()),
                res.browser_url.as_deref(),
                Some(res.view.version),
                Some(res.closed),
                res.surface_kind.map(|k| k.as_str()),
            );
            serde_json::to_value(res)
                .map_err(|e| format!("Failed to serialize kite_show result: {e}"))
        }
        "list" => {
            let views = super::store::list_views(&thread_id)?;
            Ok(json!({
                "threadId": super::store::sanitize_thread_id(&thread_id),
                "views": views
            }))
        }
        "get" => {
            let view = super::store::get_view(&thread_id, pane_from_payload())?;
            Ok(json!({ "view": view }))
        }
        "delete" => {
            let pane = pane_from_payload();
            let deleted = super::store::delete_view(&thread_id, pane)?;
            if deleted {
                super::commands::emit_show_updated(
                    &super::store::sanitize_thread_id(&thread_id),
                    pane.trim(),
                    "deleted",
                );
            }
            Ok(json!({ "deleted": deleted, "pane": pane.trim() }))
        }
        "export" => {
            let exported = super::store::export_browser_page(&thread_id, pane_from_payload())?;
            serde_json::to_value(exported)
                .map_err(|e| format!("Failed to serialize show export result: {e}"))
        }
        other => Err(format!(
            "Unknown kite show action '{other}'. Expected: upsert, list, get, delete, export."
        )),
    }
}
