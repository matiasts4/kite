//! Tauri IPC commands and live event emission for the Interactive Show Canvas.

use std::path::Path;

use base64::Engine as _;
use serde_json::{json, Value};
use tauri::Emitter;

use super::store;
use super::types::{
    ShowAnswerRequest, ShowAnswerResult, ShowBrowserExportResult, ShowLogOutput, ShowLogRunRequest,
    ShowUpsertResult, ShowViewSpec, ShowViewVersionSummary,
};

const MAX_LOCAL_IMAGE_BYTES: u64 = 10 * 1024 * 1024;

pub fn emit_show_updated(thread_id: &str, pane: &str, action: &str) {
    emit_show_updated_meta(thread_id, pane, action, None, None);
}

pub fn emit_show_updated_meta(
    thread_id: &str,
    pane: &str,
    action: &str,
    placement: Option<&str>,
    browser_url: Option<&str>,
) {
    let normalized_action = match action {
        "created" | "updated" => "upsert",
        "deleted" => "delete",
        "answered" => "answer",
        other => other,
    };
    let updated_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut payload = json!({
        "threadId": thread_id,
        "pane": pane,
        "action": normalized_action,
        "updatedAt": updated_at,
    });
    if let Some(p) = placement {
        payload["placement"] = Value::String(p.to_string());
    }
    if let Some(u) = browser_url {
        payload["browserUrl"] = Value::String(u.to_string());
    }
    if let Some(app) = crate::get_app_handle() {
        let _ = app.emit("kite-show-updated", payload);
    } else {
        crate::core_daemon::broadcast_daemon_ui_event("kite-show-updated", payload);
    }
}

fn thread_exists(thread_id: &str) -> bool {
    let clean = thread_id.trim();
    if clean.is_empty() || clean == "default" {
        return false;
    }
    if crate::persist::find_thread_direct(clean).is_some() {
        return true;
    }
    crate::persist::threads()
        .lock()
        .ok()
        .is_some_and(|all| all.iter().any(|t| t.get("id").and_then(Value::as_str) == Some(clean)))
}

fn deliver_answer_to_thread(thread_id: &str, formatted_prompt: &str) -> Result<Option<String>, String> {
    if !thread_exists(thread_id) {
        return Err("Owning thread is not active; response recorded locally.".to_string());
    }
    let receipt = crate::dispatch_wire::dispatch_send(Some(json!({
        "address": format!("thread:{thread_id}"),
        "body": formatted_prompt,
        "caller": "human",
        "allowQueue": true,
    })));
    let submitted = receipt
        .get("submitted")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let status = receipt
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("");
    if submitted || matches!(status, "submitted" | "queued" | "settled") {
        Ok(Some(format!("Delivered to thread ({status})")))
    } else {
        let err = receipt
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("runtime_offline");
        Err(format!(
            "Thread delivery deferred ({err}); response recorded locally."
        ))
    }
}

pub fn read_local_image_data_url(raw_path: &str) -> Result<String, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Image path cannot be empty.".to_string());
    }
    let path = Path::new(trimmed);
    if !path.is_file() {
        return Err(format!("Image file not found: {trimmed}"));
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => {
            return Err(format!(
                "Unsupported image extension '.{ext}'. Allowed: png, jpg, jpeg, gif, webp, svg."
            ));
        }
    };
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("Failed to inspect image file {trimmed}: {e}"))?;
    if meta.len() > MAX_LOCAL_IMAGE_BYTES {
        return Err(format!(
            "Image file exceeds 10 MiB limit ({} bytes).",
            meta.len()
        ));
    }
    let bytes =
        std::fs::read(path).map_err(|e| format!("Failed to read image file {trimmed}: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[tauri::command]
pub async fn show_list_views(thread_id: String) -> Result<Vec<ShowViewSpec>, String> {
    tauri::async_runtime::spawn_blocking(move || store::list_views(&thread_id))
        .await
        .map_err(|e| format!("show_list_views task failed: {e}"))?
}

#[tauri::command]
pub async fn show_get_view(
    thread_id: String,
    pane: String,
) -> Result<Option<ShowViewSpec>, String> {
    tauri::async_runtime::spawn_blocking(move || store::get_view(&thread_id, &pane))
        .await
        .map_err(|e| format!("show_get_view task failed: {e}"))?
}

#[tauri::command]
pub async fn show_list_versions(
    thread_id: String,
    pane: String,
) -> Result<Vec<ShowViewVersionSummary>, String> {
    tauri::async_runtime::spawn_blocking(move || store::list_versions(&thread_id, &pane))
        .await
        .map_err(|e| format!("show_list_versions task failed: {e}"))?
}

#[tauri::command]
pub async fn show_get_version(
    thread_id: String,
    pane: String,
    version: u32,
) -> Result<Option<ShowViewSpec>, String> {
    tauri::async_runtime::spawn_blocking(move || store::get_version(&thread_id, &pane, version))
        .await
        .map_err(|e| format!("show_get_version task failed: {e}"))?
}

#[tauri::command]
pub async fn show_upsert_view(input: Value) -> Result<ShowUpsertResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = store::upsert_view(&input)?;
        emit_show_updated_meta(
            &res.view.thread_id,
            &res.view.pane,
            "upsert",
            Some(res.view.placement.as_str()),
            res.browser_url.as_deref(),
        );
        Ok(res)
    })
    .await
    .map_err(|e| format!("show_upsert_view task failed: {e}"))?
}

#[tauri::command]
pub async fn show_delete_view(thread_id: String, pane: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let deleted = store::delete_view(&thread_id, &pane)?;
        if deleted {
            let tid = store::sanitize_thread_id(&thread_id);
            emit_show_updated(&tid, pane.trim(), "deleted");
        }
        Ok(deleted)
    })
    .await
    .map_err(|e| format!("show_delete_view task failed: {e}"))?
}

#[tauri::command]
pub async fn show_submit_answer(request: ShowAnswerRequest) -> Result<ShowAnswerResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = store::record_and_deliver_answer_with(
            &store::default_show_root(),
            &request,
            deliver_answer_to_thread,
        )?;
        emit_show_updated(&result.view.thread_id, &result.view.pane, "answered");
        Ok(result)
    })
    .await
    .map_err(|e| format!("show_submit_answer task failed: {e}"))?
}

#[tauri::command]
pub async fn show_run_log_command(request: ShowLogRunRequest) -> Result<ShowLogOutput, String> {
    tauri::async_runtime::spawn_blocking(move || store::run_log_command(&request))
        .await
        .map_err(|e| format!("show_run_log_command task failed: {e}"))?
}

#[tauri::command]
pub async fn show_export_browser_page(
    thread_id: String,
    pane: String,
) -> Result<ShowBrowserExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || store::export_browser_page(&thread_id, &pane))
        .await
        .map_err(|e| format!("show_export_browser_page task failed: {e}"))?
}

#[tauri::command]
pub async fn show_read_local_image(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_local_image_data_url(&path))
        .await
        .map_err(|e| format!("show_read_local_image task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::read_local_image_data_url;

    #[test]
    fn read_local_image_data_url_checks_extension_and_encodes_base64() {
        let dir = std::env::temp_dir().join(format!(
            "kite-show-cmd-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let png_path = dir.join("dot.png");
        std::fs::write(&png_path, b"\x89PNG\r\n\x1a\n").unwrap();
        let data_url = read_local_image_data_url(&png_path.to_string_lossy()).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
