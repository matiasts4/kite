//! Tauri IPC commands and live event emission for the Interactive Show Canvas.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde_json::{json, Value};
use tauri::Emitter;

use super::store;
use super::types::{
    ShowAnswerRequest, ShowAnswerResult, ShowBrowserExportResult, ShowLogOutput, ShowLogRunRequest,
    ShowUpsertResult, ShowViewSpec, ShowViewVersionSummary,
};

const MAX_LOCAL_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_LOCAL_HTML_BYTES: u64 = 2 * 1024 * 1024;
const MAX_EXPORT_BYTES: usize = 10 * 1024 * 1024;
const MAX_EXPORT_NAME_CHARS: usize = 120;

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowSaveExportRequest {
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub suggested_name: String,
    pub content: String,
    #[serde(default)]
    pub is_base64: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowSaveExportResult {
    pub saved_path: String,
}

pub fn emit_show_updated(thread_id: &str, pane: &str, action: &str) {
    emit_show_updated_full(thread_id, pane, action, None, None, None, None, None);
}

pub fn emit_show_updated_meta(
    thread_id: &str,
    pane: &str,
    action: &str,
    placement: Option<&str>,
    browser_url: Option<&str>,
) {
    emit_show_updated_full(
        thread_id,
        pane,
        action,
        placement,
        browser_url,
        None,
        None,
        None,
    );
}

#[allow(clippy::too_many_arguments)]
pub fn emit_show_updated_full(
    thread_id: &str,
    pane: &str,
    action: &str,
    placement: Option<&str>,
    browser_url: Option<&str>,
    version: Option<u32>,
    closed: Option<bool>,
    surface_kind: Option<&str>,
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
    if let Some(v) = version {
        payload["version"] = json!(v);
    }
    if let Some(c) = closed {
        payload["closed"] = Value::Bool(c);
    }
    if let Some(k) = surface_kind {
        payload["surfaceKind"] = Value::String(k.to_string());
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
    let receipt = crate::dispatch_wire::commands::dispatch_send(Some(json!({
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

fn allowed_image_roots() -> Vec<PathBuf> {
    let mut roots = vec![crate::persist::roaming_app_dir()];
    if let Ok(paths) = crate::persist::paths().lock() {
        for raw in paths.values() {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !trimmed.starts_with("\\\\") && !trimmed.starts_with("//") {
                roots.push(PathBuf::from(trimmed));
            }
        }
    }
    if let Some(ws) = crate::plugin_runtime::current_workspace_dir() {
        roots.push(ws);
    }
    roots
}

pub fn read_local_image_data_url_confined_in(
    raw_path: &str,
    allowed_roots: &[PathBuf],
) -> Result<String, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Image path cannot be empty.".to_string());
    }
    if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
        return Err("Access denied: UNC image paths are not allowed.".to_string());
    }
    let path = Path::new(trimmed);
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
    let canonical_path = std::fs::canonicalize(path)
        .map_err(|e| format!("Image file not found or inaccessible ({trimmed}): {e}"))?;
    if !canonical_path.is_file() {
        return Err(format!("Image file not found: {trimmed}"));
    }
    let is_allowed = allowed_roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|canon_root| canonical_path.starts_with(&canon_root));
    if !is_allowed {
        return Err(format!(
            "Access denied: image path '{trimmed}' is outside allowed workspace directories."
        ));
    }
    let meta = std::fs::metadata(&canonical_path)
        .map_err(|e| format!("Failed to inspect image file {trimmed}: {e}"))?;
    if meta.len() > MAX_LOCAL_IMAGE_BYTES {
        return Err(format!(
            "Image file exceeds 10 MiB limit ({} bytes).",
            meta.len()
        ));
    }
    let bytes = std::fs::read(&canonical_path)
        .map_err(|e| format!("Failed to read image file {trimmed}: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

pub fn read_local_image_data_url(raw_path: &str) -> Result<String, String> {
    read_local_image_data_url_confined_in(raw_path, &allowed_image_roots())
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
        let action = if res.closed { "close" } else { "upsert" };
        emit_show_updated_full(
            &res.view.thread_id,
            &res.view.pane,
            action,
            Some(res.view.placement.as_str()),
            res.browser_url.as_deref(),
            Some(res.view.version),
            Some(res.closed),
            res.surface_kind.map(|k| k.as_str()),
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

fn allowed_html_roots() -> Vec<PathBuf> {
    let app_dir = crate::persist::roaming_app_dir();
    let mut roots = vec![app_dir.join("show"), app_dir.join("plugin_data")];
    if let Ok(paths) = crate::persist::paths().lock() {
        for raw in paths.values() {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let ws = PathBuf::from(trimmed);
                roots.push(ws.join(".stitch"));
                roots.push(ws.join(".kite").join("prototypes"));
            }
        }
    }
    if let Some(ws) = crate::plugin_runtime::current_workspace_dir() {
        roots.push(ws.join(".stitch"));
        roots.push(ws.join(".kite").join("prototypes"));
    }
    roots
}

pub fn read_local_html_confined_in(
    raw_path: &str,
    allowed_roots: &[PathBuf],
) -> Result<String, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("HTML path cannot be empty.".to_string());
    }
    let path = Path::new(trimmed);
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !matches!(ext.as_str(), "html" | "htm") {
        return Err(format!(
            "Unsupported HTML extension '.{ext}'. Allowed: html, htm."
        ));
    }
    let canonical_path = std::fs::canonicalize(path)
        .map_err(|e| format!("HTML file not found or inaccessible ({trimmed}): {e}"))?;
    if !canonical_path.is_file() {
        return Err(format!("HTML path is not a file: {trimmed}"));
    }

    let is_allowed = allowed_roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|canon_root| canonical_path.starts_with(&canon_root));
    if !is_allowed {
        return Err(format!(
            "Access denied: HTML path '{trimmed}' is outside allowed prototype directories."
        ));
    }

    let meta = std::fs::metadata(&canonical_path)
        .map_err(|e| format!("Failed to inspect HTML file {trimmed}: {e}"))?;
    if meta.len() > MAX_LOCAL_HTML_BYTES {
        return Err(format!(
            "HTML file exceeds 2 MiB limit ({} bytes).",
            meta.len()
        ));
    }

    std::fs::read_to_string(&canonical_path)
        .map_err(|e| format!("Failed to read HTML file {trimmed}: {e}"))
}

pub fn read_local_html_confined(raw_path: &str) -> Result<String, String> {
    read_local_html_confined_in(raw_path, &allowed_html_roots())
}

#[tauri::command]
pub async fn show_read_local_html(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_local_html_confined(&path))
        .await
        .map_err(|e| format!("show_read_local_html task failed: {e}"))?
}

fn sanitize_export_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Export filename cannot be empty.".to_string());
    }
    if trimmed.contains('\0') || trimmed.contains("..") {
        return Err("Invalid export filename: path traversal ('..') is not allowed.".to_string());
    }
    let leaf = trimmed.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = leaf
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');
    if cleaned.is_empty() || cleaned.contains("..") {
        return Err("Invalid export filename after sanitization.".to_string());
    }
    if cleaned.chars().count() > MAX_EXPORT_NAME_CHARS {
        return Err(format!(
            "Export filename exceeds maximum length of {MAX_EXPORT_NAME_CHARS} characters."
        ));
    }
    let ext = Path::new(cleaned)
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "mmd" | "svg" | "md" | "csv" | "png" | "json" | "html" | "patch" | "txt"
    ) {
        return Err(format!(
            "Unsupported export extension '.{ext}'. Allowed: mmd, svg, md, csv, png, json, html, patch, txt."
        ));
    }
    Ok(cleaned.to_string())
}

fn clean_export_display_path(path: &Path) -> String {
    let canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    canon.to_string_lossy().replace(r"\\?\", "")
}

pub fn save_export_file_in(
    request: &ShowSaveExportRequest,
    allowed_roots: &[PathBuf],
    default_exports_dir: &Path,
) -> Result<ShowSaveExportResult, String> {
    let safe_name = sanitize_export_filename(&request.suggested_name)?;

    let bytes: Vec<u8> = if request.is_base64 {
        let trimmed = request.content.trim();
        let raw_b64 = trimmed
            .strip_prefix("data:")
            .and_then(|rest| rest.split_once(";base64,"))
            .map(|(_, b64)| b64.trim())
            .unwrap_or(trimmed);
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(raw_b64)
            .map_err(|e| format!("Invalid base64 export payload: {e}"))?;
        if decoded.len() > MAX_EXPORT_BYTES {
            return Err(format!(
                "Export payload exceeds 10 MiB limit ({} bytes).",
                decoded.len()
            ));
        }
        decoded
    } else {
        let raw = request.content.as_bytes();
        if raw.len() > MAX_EXPORT_BYTES {
            return Err(format!(
                "Export payload exceeds 10 MiB limit ({} bytes).",
                raw.len()
            ));
        }
        raw.to_vec()
    };

    let target_dir = if let Some(ws_raw) = request
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if ws_raw.starts_with("\\\\") || ws_raw.starts_with("//") {
            return Err("Access denied: UNC workspace paths are not allowed.".to_string());
        }
        let canon_ws = std::fs::canonicalize(ws_raw)
            .map_err(|e| format!("Workspace directory not found or inaccessible ({ws_raw}): {e}"))?;
        if !canon_ws.is_dir() {
            return Err(format!("Workspace path is not a directory: {ws_raw}"));
        }
        if !allowed_roots.is_empty() {
            let is_allowed = allowed_roots
                .iter()
                .filter_map(|root| std::fs::canonicalize(root).ok())
                .any(|canon_root| canon_ws.starts_with(&canon_root));
            if !is_allowed {
                return Err(format!(
                    "Access denied: workspace path '{ws_raw}' is outside allowed workspace directories."
                ));
            }
        }
        let docs_dir = canon_ws.join("docs");
        let candidate = if docs_dir.is_dir() {
            docs_dir
        } else {
            canon_ws.clone()
        };
        let canon_target = std::fs::canonicalize(&candidate)
            .map_err(|e| format!("Export target directory inaccessible: {e}"))?;
        if !canon_target.starts_with(&canon_ws) {
            return Err("Access denied: export directory escapes workspace root.".to_string());
        }
        canon_target
    } else {
        std::fs::create_dir_all(default_exports_dir).map_err(|e| {
            format!(
                "Failed to create exports directory {}: {e}",
                default_exports_dir.display()
            )
        })?;
        std::fs::canonicalize(default_exports_dir)
            .map_err(|e| format!("Exports directory inaccessible: {e}"))?
    };

    let dest_path = target_dir.join(&safe_name);
    let tmp_path = target_dir.join(format!(
        ".{safe_name}.tmp.{}.{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::write(&tmp_path, &bytes)
        .map_err(|e| format!("Failed to write export temp file {}: {e}", tmp_path.display()))?;
    if let Err(rename_err) = std::fs::rename(&tmp_path, &dest_path) {
        if dest_path.exists() {
            let _ = std::fs::remove_file(&dest_path);
            std::fs::rename(&tmp_path, &dest_path).map_err(|e| {
                let _ = std::fs::remove_file(&tmp_path);
                format!(
                    "Failed to commit export file {}: {e} (initial: {rename_err})",
                    dest_path.display()
                )
            })?;
        } else {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!(
                "Failed to commit export file {}: {rename_err}",
                dest_path.display()
            ));
        }
    }

    Ok(ShowSaveExportResult {
        saved_path: clean_export_display_path(&dest_path),
    })
}

#[tauri::command]
pub async fn show_submit_surface_event(
    request: kite_show::surface::SurfaceEventRequest,
) -> Result<kite_show::surface::SurfaceEventResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = kite_show::surface::events::apply_surface_event_with(
            &store::default_show_root(),
            &request,
            deliver_answer_to_thread,
        )?;
        if res.ok {
            let (tid, pane, placement, closed, surface_kind) = match res.view.as_ref() {
                Some(v) => (
                    v.thread_id.as_str(),
                    v.pane.as_str(),
                    Some(v.placement.as_str()),
                    Some(v.closed),
                    v.surface_kind.map(|k| k.as_str()),
                ),
                None => (
                    request.thread_id.as_str(),
                    request.pane.as_str(),
                    None,
                    None,
                    None,
                ),
            };
            emit_show_updated_full(
                tid,
                pane,
                "updated",
                placement,
                None,
                Some(res.current_version),
                closed,
                surface_kind,
            );
        }
        Ok(res)
    })
    .await
    .map_err(|e| format!("show_submit_surface_event task failed: {e}"))?
}

#[tauri::command]
pub async fn show_get_agent_ui_mode() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| store::read_agent_ui_mode().as_str().to_string())
        .await
        .map_err(|e| format!("show_get_agent_ui_mode task failed: {e}"))
}

#[tauri::command]
pub async fn show_set_agent_ui_mode(mode: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let parsed = kite_show::surface::mode::AgentUiMode::parse(&mode).ok_or_else(|| {
            format!("Invalid Agent UI mode '{mode}'. Expected: proactive, asked, or off.")
        })?;
        store::write_agent_ui_mode(parsed)?;
        let mode_str = parsed.as_str().to_string();
        let payload = json!({ "mode": mode_str });
        if let Some(app) = crate::get_app_handle() {
            let _ = app.emit("kite-agent-ui-mode-changed", payload);
        } else {
            crate::core_daemon::broadcast_daemon_ui_event("kite-agent-ui-mode-changed", payload);
        }
        Ok(mode_str)
    })
    .await
    .map_err(|e| format!("show_set_agent_ui_mode task failed: {e}"))?
}

#[tauri::command]
pub async fn show_save_export_file(
    request: ShowSaveExportRequest,
) -> Result<ShowSaveExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let exports_dir = store::default_show_root().join("exports");
        save_export_file_in(&request, &allowed_image_roots(), &exports_dir)
    })
    .await
    .map_err(|e| format!("show_save_export_file task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::{
        read_local_html_confined_in, read_local_image_data_url,
        read_local_image_data_url_confined_in, save_export_file_in, ShowSaveExportRequest,
        MAX_LOCAL_HTML_BYTES,
    };
    use base64::Engine as _;
    use serde_json::json;

    #[test]
    fn read_local_image_data_url_checks_extension_and_encodes_base64() {
        let dir = std::env::temp_dir().join(format!(
            "kite-show-cmd-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let outside = std::env::temp_dir().join(format!(
            "kite-show-cmd-outside-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        std::fs::create_dir_all(&outside).expect("create outside dir");
        let png_path = dir.join("dot.png");
        let outside_svg = outside.join("secret.svg");
        std::fs::write(&png_path, b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(&outside_svg, b"<svg/>").unwrap();

        let ws_id = format!("ws-show-img-{}", uuid::Uuid::new_v4().simple());
        crate::persist::paths()
            .lock()
            .unwrap()
            .insert(ws_id.clone(), dir.to_string_lossy().into_owned());

        let data_url = read_local_image_data_url(&png_path.to_string_lossy()).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));

        assert!(read_local_image_data_url("\\\\attacker\\share\\evil.png").is_err());
        assert!(read_local_image_data_url("/etc/passwd.png").is_err());
        let err_out = read_local_image_data_url_confined_in(
            &outside_svg.to_string_lossy(),
            &[dir.clone()],
        )
        .unwrap_err();
        assert!(err_out.contains("outside allowed"), "got: {err_out}");

        crate::persist::paths().lock().unwrap().remove(&ws_id);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn read_local_html_confined_enforces_roots_extension_and_size_cap() {
        let base = std::env::temp_dir().join(format!(
            "kite-show-html-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let ok_html = allowed.join("preview.html");
        std::fs::write(&ok_html, "<html><body>ok</body></html>").unwrap();
        let ok_htm = allowed.join("legacy.HTM");
        std::fs::write(&ok_htm, "<html><body>htm</body></html>").unwrap();
        let outside_html = outside.join("secret.html");
        std::fs::write(&outside_html, "<html><body>secret</body></html>").unwrap();
        let bad_ext = allowed.join("script.js");
        std::fs::write(&bad_ext, "console.log(1)").unwrap();
        let too_big = allowed.join("huge.html");
        std::fs::write(&too_big, vec![b'a'; (MAX_LOCAL_HTML_BYTES as usize) + 1]).unwrap();

        let roots = vec![allowed.clone()];

        assert_eq!(
            read_local_html_confined_in(&ok_html.to_string_lossy(), &roots).unwrap(),
            "<html><body>ok</body></html>"
        );
        assert_eq!(
            read_local_html_confined_in(&ok_htm.to_string_lossy(), &roots).unwrap(),
            "<html><body>htm</body></html>"
        );

        let traversal = allowed.join("..").join("outside").join("secret.html");
        let err_trav = read_local_html_confined_in(&traversal.to_string_lossy(), &roots).unwrap_err();
        assert!(err_trav.contains("outside allowed"), "got: {err_trav}");

        let err_outside = read_local_html_confined_in(&outside_html.to_string_lossy(), &roots).unwrap_err();
        assert!(err_outside.contains("outside allowed"), "got: {err_outside}");

        let err_ext = read_local_html_confined_in(&bad_ext.to_string_lossy(), &roots).unwrap_err();
        assert!(err_ext.contains("Unsupported HTML extension"), "got: {err_ext}");

        let err_size = read_local_html_confined_in(&too_big.to_string_lossy(), &roots).unwrap_err();
        assert!(err_size.contains("2 MiB"), "got: {err_size}");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn save_export_file_confines_to_workspace_and_rejects_traversal_and_bad_extensions() {
        let base = std::env::temp_dir().join(format!(
            "kite-show-export-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws = base.join("ws");
        let ws_docs = ws.join("docs");
        let outside = base.join("outside");
        let fallback_exports = base.join("exports");
        std::fs::create_dir_all(&ws_docs).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let allowed = vec![ws.clone()];

        // 1. Text export writes into <workspace>/docs/ when docs exists
        let ok_res = save_export_file_in(
            &ShowSaveExportRequest {
                workspace_path: Some(ws.to_string_lossy().into_owned()),
                suggested_name: "architecture.mmd".to_string(),
                content: "flowchart TD\n  A --> B\n".to_string(),
                is_base64: false,
            },
            &allowed,
            &fallback_exports,
        )
        .expect("export to docs");
        assert!(ok_res.saved_path.ends_with("architecture.mmd"));
        assert_eq!(
            std::fs::read_to_string(ws_docs.join("architecture.mmd")).unwrap(),
            "flowchart TD\n  A --> B\n"
        );

        // 2. Base64 PNG export to fallback exports dir when workspace_path is None
        let png_b64 = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\n");
        let b64_res = save_export_file_in(
            &ShowSaveExportRequest {
                workspace_path: None,
                suggested_name: "diagram.png".to_string(),
                content: format!("data:image/png;base64,{png_b64}"),
                is_base64: true,
            },
            &allowed,
            &fallback_exports,
        )
        .expect("base64 export");
        assert!(b64_res.saved_path.ends_with("diagram.png"));
        assert_eq!(
            std::fs::read(fallback_exports.join("diagram.png")).unwrap(),
            b"\x89PNG\r\n\x1a\n"
        );

        // 3. Reject '..' traversal in suggested_name
        let err_trav = save_export_file_in(
            &ShowSaveExportRequest {
                workspace_path: Some(ws.to_string_lossy().into_owned()),
                suggested_name: "../escape.md".to_string(),
                content: "nope".to_string(),
                is_base64: false,
            },
            &allowed,
            &fallback_exports,
        )
        .unwrap_err();
        assert!(err_trav.contains(".."), "got: {err_trav}");

        // 4. Reject unsafe extensions
        let err_ext = save_export_file_in(
            &ShowSaveExportRequest {
                workspace_path: Some(ws.to_string_lossy().into_owned()),
                suggested_name: "evil.exe".to_string(),
                content: "MZ".to_string(),
                is_base64: false,
            },
            &allowed,
            &fallback_exports,
        )
        .unwrap_err();
        assert!(err_ext.contains("Unsupported export extension"), "got: {err_ext}");

        // 5. Reject workspace outside allowed roots
        let err_out = save_export_file_in(
            &ShowSaveExportRequest {
                workspace_path: Some(outside.to_string_lossy().into_owned()),
                suggested_name: "note.md".to_string(),
                content: "secret".to_string(),
                is_base64: false,
            },
            &allowed,
            &fallback_exports,
        )
        .unwrap_err();
        assert!(err_out.contains("outside allowed"), "got: {err_out}");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn surface_event_roundtrip_updates_version_and_detects_conflict() {
        let base = std::env::temp_dir().join(format!(
            "kite-show-surface-evt-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();

        let created = crate::show_canvas::store::upsert_view_in(
            &base,
            &json!({
                "action": "show",
                "id": "deploy-plan",
                "kind": "checklist",
                "title": "Deploy Plan",
                "threadId": "th-evt-1",
                "spec": {
                    "items": [
                        { "id": "s1", "label": "Run tests", "status": "pending" },
                        { "id": "s2", "label": "Build release", "status": "pending" }
                    ]
                }
            }),
        )
        .expect("create surface");
        assert_eq!(created.view.version, 1);

        let delivered = std::cell::RefCell::new(String::new());
        let evt_res = kite_show::surface::events::apply_surface_event_with(
            &base,
            &kite_show::surface::SurfaceEventRequest {
                thread_id: "th-evt-1".to_string(),
                pane: "deploy-plan".to_string(),
                op: "edit".to_string(),
                base_version: Some(1),
                spec: Some(json!({
                    "items": [
                        { "id": "s1", "label": "Run tests", "status": "done" },
                        { "id": "s2", "label": "Build release", "status": "pending" }
                    ]
                })),
                summary: vec!["Checked off Run tests".to_string()],
                changes: None,
                note: Some("Proceed to build".to_string()),
                payload: None,
            },
            |_tid, prompt| {
                *delivered.borrow_mut() = prompt.to_string();
                Ok(Some("Delivered".to_string()))
            },
        )
        .expect("apply event");

        assert!(evt_res.ok);
        assert_eq!(evt_res.current_version, 2);
        assert!(evt_res.delivered_to_thread);
        assert!(delivered.borrow().contains("Checked off Run tests"));

        // Stale base_version returns conflict without mutating
        let conflict = kite_show::surface::events::apply_surface_event_with(
            &base,
            &kite_show::surface::SurfaceEventRequest {
                thread_id: "th-evt-1".to_string(),
                pane: "deploy-plan".to_string(),
                op: "edit".to_string(),
                base_version: Some(1),
                spec: None,
                summary: vec![],
                changes: None,
                note: None,
                payload: None,
            },
            |_, _| Ok(None),
        )
        .expect("conflict check");
        assert!(!conflict.ok);
        assert_eq!(conflict.conflict, Some(true));
        assert_eq!(conflict.current_version, 2);

        let _ = std::fs::remove_dir_all(&base);
    }
}
