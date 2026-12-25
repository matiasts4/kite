//! Tauri IPC commands for Kite Code's extensible plugin runtime.

use crate::persist::{body, workspace_path};
use crate::plugin_runtime::catalog::{PluginCatalogFetchResult, PluginCatalogSource};
use crate::plugin_runtime::mcp_apps::{McpAppEntrypointDto, McpAppResourcePayload};
use crate::plugin_runtime::registry::{load_runtime_settings, CustomMcpInstallSpec};
use crate::plugin_runtime::scheduler::ScheduledSidecarStatusDto;
use crate::plugin_runtime::types::{
    KiteCoreModuleDto, PluginAuditSummaryDto, PluginConfigFieldStatusDto,
    PluginConfigSaveResultDto, PluginMcpTestResultDto, PluginRecordDto, PluginRuntimeSettings,
    SharedRootPluginPreviewDto, SidecarAvailabilityDto, SidecarStatusSnapshot,
};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn resolve_workspace_from_req(req: Option<&Value>) -> Option<PathBuf> {
    let req = req?;
    if let Some(ws_path) = req
        .get("workspacePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(ws_path);
        if p.is_dir() {
            return Some(p);
        }
    }
    if let Some(ws_id) = req
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(resolved) = workspace_path(ws_id) {
            let p = PathBuf::from(resolved);
            if p.is_dir() {
                return Some(p);
            }
        }
    }
    None
}

fn required_str_field<'a>(req: &'a Value, keys: &[&str], label: &str) -> Result<&'a str, String> {
    for key in keys {
        if let Some(val) = req.get(*key).and_then(Value::as_str) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed);
            }
        }
    }
    Err(format!("Missing required field '{label}'."))
}

#[tauri::command]
pub async fn plugin_runtime_list(request: Option<Value>) -> Result<Vec<PluginRecordDto>, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(req.as_ref());
        let refresh = req
            .as_ref()
            .and_then(|r| r.get("refresh").and_then(Value::as_bool))
            .unwrap_or(false);
        Ok(crate::plugin_runtime::plugin_records_for(
            ws.as_deref(),
            refresh,
        ))
    })
    .await
    .map_err(|e| format!("plugin_runtime_list task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_refresh(request: Option<Value>) -> Result<Vec<PluginRecordDto>, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(req.as_ref());
        Ok(crate::plugin_runtime::plugin_records_for(
            ws.as_deref(),
            true,
        ))
    })
    .await
    .map_err(|e| format!("plugin_runtime_refresh task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_get_settings() -> Result<PluginRuntimeSettings, String> {
    tauri::async_runtime::spawn_blocking(load_runtime_settings)
        .await
        .map_err(|e| format!("plugin_runtime_get_settings task failed: {e}"))
}

#[tauri::command]
pub async fn plugin_runtime_save_settings(
    request: Option<Value>,
) -> Result<PluginRuntimeSettings, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing plugin runtime settings payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(Some(&req));
        let settings_val = req.get("settings").cloned().unwrap_or(req);
        let parsed: PluginRuntimeSettings = serde_json::from_value(settings_val)
            .map_err(|e| format!("Invalid plugin runtime settings: {e}"))?;
        crate::plugin_runtime::save_settings_and_sync(parsed, ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_save_settings task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_set_enabled(
    request: Option<Value>,
) -> Result<Vec<PluginRecordDto>, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing plugin toggle payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir_id = required_str_field(&req, &["dirId", "dir_id", "id"], "dirId")?;
        let enabled = req
            .get("enabled")
            .and_then(Value::as_bool)
            .ok_or_else(|| "Missing required boolean 'enabled'.".to_string())?;
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::set_plugin_enabled_and_sync(dir_id, enabled, ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_set_enabled task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_install_folder(
    request: Option<Value>,
) -> Result<PluginRecordDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing folder install payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let path_str = required_str_field(&req, &["path", "folderPath"], "path")?;
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::install_folder_and_sync(Path::new(path_str), ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_install_folder task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_install_git(
    request: Option<Value>,
) -> Result<PluginRecordDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing Git install payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let repo_url = required_str_field(&req, &["repoUrl", "url"], "repoUrl")?.to_string();
        let git_ref = req
            .get("gitRef")
            .or_else(|| req.get("ref"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let subdir = req
            .get("subdir")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::install_git_and_sync(
            &repo_url,
            git_ref.as_deref(),
            subdir.as_deref(),
            ws.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("plugin_runtime_install_git task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_install_archive(
    request: Option<Value>,
) -> Result<PluginRecordDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing archive install payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let path_str = required_str_field(&req, &["path", "archivePath"], "path")?;
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::install_archive_and_sync(Path::new(path_str), ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_install_archive task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_install_custom_mcp(
    request: Option<Value>,
) -> Result<PluginRecordDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing custom MCP install payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(Some(&req));
        let spec_val = req.get("spec").cloned().unwrap_or(req);
        let spec: CustomMcpInstallSpec = serde_json::from_value(spec_val)
            .map_err(|e| format!("Invalid custom MCP payload: {e}"))?;
        crate::plugin_runtime::install_custom_mcp_and_sync(&spec, ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_install_custom_mcp task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_uninstall(request: Option<Value>) -> Result<(), String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing uninstall payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir_id = required_str_field(&req, &["dirId", "dir_id", "id"], "dirId")?;
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::uninstall_plugin_and_sync(dir_id, ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_uninstall task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_pick_folder(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let mode = body(&request)
        .and_then(|r| r.get("mode").and_then(Value::as_str))
        .unwrap_or("folder")
        .to_string();

    let picked = tokio::task::spawn_blocking(move || {
        if mode == "archive" {
            app.dialog()
                .file()
                .set_title("Choose a plugin archive (.zip)")
                .add_filter("ZIP archive", &["zip"])
                .blocking_pick_file()
        } else {
            app.dialog()
                .file()
                .set_title("Choose a plugin folder")
                .blocking_pick_folder()
        }
    })
    .await
    .map_err(|e| format!("plugin_runtime_pick_folder task failed: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("Invalid selected path: {e}"))?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn plugin_runtime_sidecar_action(
    request: Option<Value>,
) -> Result<SidecarStatusSnapshot, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing sidecar action payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let namespaced_id =
            required_str_field(&req, &["namespacedId", "sidecarId", "id"], "namespacedId")?;
        let action = required_str_field(&req, &["action"], "action")?;
        let view_path = req
            .get("viewPath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::sidecar_action(namespaced_id, action, view_path, ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_sidecar_action task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_sidecar_logs(request: Option<Value>) -> Result<Vec<String>, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing sidecar logs payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let namespaced_id =
            required_str_field(&req, &["namespacedId", "sidecarId", "id"], "namespacedId")?;
        let tail = req
            .get("tailLines")
            .and_then(Value::as_u64)
            .unwrap_or(200) as usize;
        Ok(crate::plugin_runtime::sidecar_logs(namespaced_id, tail))
    })
    .await
    .map_err(|e| format!("plugin_runtime_sidecar_logs task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_list_sidecars(
    request: Option<Value>,
) -> Result<Vec<SidecarStatusSnapshot>, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(req.as_ref());
        Ok(crate::plugin_runtime::list_ui_sidecars(ws.as_deref()))
    })
    .await
    .map_err(|e| format!("plugin_runtime_list_sidecars task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_diagnose_sidecar(
    request: Option<Value>,
) -> Result<SidecarAvailabilityDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing sidecar diagnostic payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let namespaced_id =
            required_str_field(&req, &["namespacedId", "sidecarId", "id"], "namespacedId")?;
        let ws = resolve_workspace_from_req(Some(&req));
        Ok(
            crate::plugin_runtime::availability::diagnose_sidecar_availability(
                namespaced_id,
                ws.as_deref(),
            ),
        )
    })
    .await
    .map_err(|e| format!("plugin_runtime_diagnose_sidecar task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_preview_shared_roots(
) -> Result<Vec<SharedRootPluginPreviewDto>, String> {
    tauri::async_runtime::spawn_blocking(
        crate::plugin_runtime::availability::preview_shared_root_plugins,
    )
    .await
    .map_err(|e| format!("plugin_runtime_preview_shared_roots task failed: {e}"))
}

#[tauri::command]
pub async fn plugin_mcp_app_list_entrypoints(
    request: Option<Value>,
) -> Result<Vec<McpAppEntrypointDto>, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(req.as_ref());
        Ok(crate::plugin_runtime::mcp_apps::list_mcp_app_entrypoints(
            ws.as_deref(),
        ))
    })
    .await
    .map_err(|e| format!("plugin_mcp_app_list_entrypoints task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_mcp_app_read_resource(
    request: Option<Value>,
) -> Result<McpAppResourcePayload, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing MCP App resource request payload.".to_string())?;
    let server_name =
        required_str_field(&req, &["serverName", "server_name"], "serverName")?.to_string();
    let uri = required_str_field(&req, &["uri", "resourceUri"], "uri")?.to_string();
    let ws = resolve_workspace_from_req(Some(&req));
    crate::plugin_runtime::mcp_apps::read_mcp_app_resource(&server_name, &uri, ws.as_deref()).await
}

#[tauri::command]
pub async fn plugin_mcp_app_call_tool(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing MCP App tool call payload.".to_string())?;
    let instance_id =
        required_str_field(&req, &["instanceId", "instance_id"], "instanceId")?.to_string();
    let server_name =
        required_str_field(&req, &["serverName", "server_name"], "serverName")?.to_string();
    let tool_name =
        required_str_field(&req, &["toolName", "tool_name"], "toolName")?.to_string();
    let arguments = req
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
    let ws = resolve_workspace_from_req(Some(&req));
    crate::plugin_runtime::mcp_apps::call_mcp_app_tool(
        &instance_id,
        &server_name,
        &tool_name,
        arguments,
        ws.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn plugin_catalog_list_sources() -> Result<Vec<PluginCatalogSource>, String> {
    tauri::async_runtime::spawn_blocking(crate::plugin_runtime::catalog::list_catalog_sources)
        .await
        .map_err(|e| format!("plugin_catalog_list_sources task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_catalog_save_sources(
    request: Option<Value>,
) -> Result<Vec<PluginCatalogSource>, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing catalog sources payload.".to_string())?;
    let sources_val = req
        .get("sources")
        .cloned()
        .ok_or_else(|| "Missing 'sources' array in catalog payload.".to_string())?;
    let sources: Vec<PluginCatalogSource> = serde_json::from_value(sources_val)
        .map_err(|e| format!("Invalid catalog sources payload: {e}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_runtime::catalog::save_catalog_sources(sources)
    })
    .await
    .map_err(|e| format!("plugin_catalog_save_sources task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_catalog_fetch(
    request: Option<Value>,
) -> Result<PluginCatalogFetchResult, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(req.as_ref());
        crate::plugin_runtime::catalog::fetch_catalog(ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_catalog_fetch task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_catalog_install(request: Option<Value>) -> Result<PluginRecordDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing catalog install payload.".to_string())?;
    let source_id =
        required_str_field(&req, &["sourceId", "source_id"], "sourceId")?.to_string();
    let entry_id = required_str_field(&req, &["entryId", "entry_id"], "entryId")?.to_string();
    let ws = resolve_workspace_from_req(Some(&req));
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_runtime::catalog::install_catalog_entry(&source_id, &entry_id, ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_catalog_install task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_scheduled_sidecars_status(
    request: Option<Value>,
) -> Result<Vec<ScheduledSidecarStatusDto>, String> {
    let req = body(&request).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        let ws = resolve_workspace_from_req(req.as_ref());
        Ok(crate::plugin_runtime::scheduler::list_scheduled_sidecars_status(ws.as_deref()))
    })
    .await
    .map_err(|e| format!("plugin_scheduled_sidecars_status task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_get_config(
    request: Option<Value>,
) -> Result<Vec<PluginConfigFieldStatusDto>, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing plugin config request payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir_id = required_str_field(&req, &["dirId", "dir_id", "id"], "dirId")?;
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::get_plugin_config_status(dir_id, ws.as_deref())
    })
    .await
    .map_err(|e| format!("plugin_runtime_get_config task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_save_config(
    request: Option<Value>,
) -> Result<PluginConfigSaveResultDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing plugin config save payload.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir_id = required_str_field(&req, &["dirId", "dir_id", "id"], "dirId")?;
        let mut updates = BTreeMap::new();
        if let Some(obj) = req
            .get("values")
            .or_else(|| req.get("updates"))
            .and_then(Value::as_object)
        {
            for (k, v) in obj {
                if let Some(s) = v.as_str() {
                    updates.insert(k.clone(), s.to_string());
                }
            }
        }
        let clear_keys = req
            .get("clearKeys")
            .or_else(|| req.get("clear_keys"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let ws = resolve_workspace_from_req(Some(&req));
        crate::plugin_runtime::save_plugin_config_and_sync(
            dir_id,
            &updates,
            &clear_keys,
            ws.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("plugin_runtime_save_config task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_runtime_test_mcp_server(
    request: Option<Value>,
) -> Result<PluginMcpTestResultDto, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| "Missing MCP server test payload.".to_string())?;
    let server_id =
        required_str_field(&req, &["serverId", "server_id", "id"], "serverId")?.to_string();
    let ws = resolve_workspace_from_req(Some(&req));
    crate::plugin_runtime::test_plugin_mcp_server(&server_id, ws.as_deref()).await
}

#[tauri::command]
pub fn plugin_runtime_audit_manifest(
    dir_id: String,
    workspace_path: Option<String>,
) -> Result<PluginAuditSummaryDto, String> {
    let ws = workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir());
    crate::plugin_runtime::audit_plugin_manifest(&dir_id, ws.as_deref())
}

#[tauri::command]
pub async fn plugin_runtime_list_core_modules() -> Vec<KiteCoreModuleDto> {
    vec![
        KiteCoreModuleDto {
            id: "kite-dispatch".to_string(),
            name: "Kite Dispatch".to_string(),
            description: "Subagent, swarm, routine, campaign, and inter-agent messaging orchestration.".to_string(),
            category: "orchestration".to_string(),
            always_active: true,
        },
        KiteCoreModuleDto {
            id: "kite-ctx".to_string(),
            name: "Kite Context Engine".to_string(),
            description: "Lossless context compression, batch search, code outlines, and session handoffs.".to_string(),
            category: "context".to_string(),
            always_active: true,
        },
        KiteCoreModuleDto {
            id: "kite_browser".to_string(),
            name: "Kite Browser".to_string(),
            description: "Embedded RightDock web browser automation, DOM snapshots, and UI verification.".to_string(),
            category: "browser".to_string(),
            always_active: true,
        },
        KiteCoreModuleDto {
            id: "kite_android".to_string(),
            name: "Kite Android".to_string(),
            description: "Android device and AVD control, layout inspection, and screenshot telemetry.".to_string(),
            category: "mobile".to_string(),
            always_active: true,
        },
        KiteCoreModuleDto {
            id: "kite-space".to_string(),
            name: "KiteSpace".to_string(),
            description: "Isolated CoW/worktree agent workspaces, progressive peer radar, and transactional Git landing.".to_string(),
            category: "workspaces".to_string(),
            always_active: true,
        },
    ]
}
