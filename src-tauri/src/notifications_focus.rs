use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

pub const NOTIFICATION_FOCUS_EVENT: &str = "kite:notification-focus";
const MAX_TARGET_FIELD_LEN: usize = 160;
const ALLOWED_MODES: [&str; 4] = ["chat", "code", "agent", "thread"];

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationFocusTarget {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

fn sanitize_optional_id(field: &str, value: Option<String>) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_TARGET_FIELD_LEN {
        return Err(format!(
            "notification focus {field} exceeds {MAX_TARGET_FIELD_LEN} characters"
        ));
    }
    if trimmed.chars().any(|ch| ch.is_control()) {
        return Err(format!(
            "notification focus {field} contains invalid control characters"
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn validate_focus_target(
    target: NotificationFocusTarget,
) -> Result<NotificationFocusTarget, String> {
    let thread_id = sanitize_optional_id("threadId", target.thread_id)?;
    let workspace_id = sanitize_optional_id("workspaceId", target.workspace_id)?;
    let agent_id = sanitize_optional_id("agentId", target.agent_id)?;
    let mode = match sanitize_optional_id("mode", target.mode)? {
        Some(raw_mode) => {
            let normalized = raw_mode.to_ascii_lowercase();
            if !ALLOWED_MODES.contains(&normalized.as_str()) {
                return Err(format!("unsupported notification focus mode '{raw_mode}'"));
            }
            Some(normalized)
        }
        None => None,
    };

    if thread_id.is_none() && workspace_id.is_none() && agent_id.is_none() && mode.is_none() {
        return Err(
            "notification focus target requires at least one of threadId, workspaceId, agentId, or mode"
                .to_string(),
        );
    }

    Ok(NotificationFocusTarget {
        thread_id,
        workspace_id,
        agent_id,
        mode,
    })
}

pub fn encode_focus_payload(target: &NotificationFocusTarget) -> Result<String, String> {
    let validated = validate_focus_target(target.clone())?;
    serde_json::to_string(&validated)
        .map_err(|err| format!("failed to encode notification focus payload: {err}"))
}

pub fn decode_focus_payload(raw: &str) -> Result<NotificationFocusTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("notification focus payload is empty".to_string());
    }
    let parsed: NotificationFocusTarget = serde_json::from_str(trimmed)
        .map_err(|err| format!("failed to decode notification focus payload: {err}"))?;
    validate_focus_target(parsed)
}

#[tauri::command]
pub fn notification_focus_target(
    app: tauri::AppHandle,
    target: NotificationFocusTarget,
) -> Result<(), String> {
    let validated = validate_focus_target(target)?;

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }

    app.emit(NOTIFICATION_FOCUS_EVENT, &validated)
        .map_err(|err| format!("failed to emit {NOTIFICATION_FOCUS_EVENT}: {err}"))?;

    Ok(())
}

#[cfg(test)]
#[path = "notifications_focus_tests.rs"]
mod tests;
