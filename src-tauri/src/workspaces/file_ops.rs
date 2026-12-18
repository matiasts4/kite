//! File and folder reveal / open operations for workspaces and file trees.

use serde_json::Value;
use std::path::{Path, PathBuf};

use crate::persist::workspace_path;

pub fn open_folder(path: &str) -> Result<(), String> {
    let result = {
        #[cfg(windows)]
        {
            std::process::Command::new("explorer").arg(path).spawn()
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(path).spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open").arg(path).spawn()
        }
    };
    result
        .map(|_| ())
        .map_err(|_| "This folder could not be shown.".to_string())
}

pub fn reveal_path_in_file_manager(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err("This file could not be found.".to_string());
    }
    let result = {
        #[cfg(windows)]
        {
            if path.is_file() {
                std::process::Command::new("explorer")
                    .arg(format!("/select,{}", path.to_string_lossy()))
                    .spawn()
            } else {
                std::process::Command::new("explorer")
                    .arg(path.to_string_lossy().as_ref())
                    .spawn()
            }
        }
        #[cfg(target_os = "macos")]
        {
            if path.is_file() {
                std::process::Command::new("open")
                    .args(["-R", &path.to_string_lossy()])
                    .spawn()
            } else {
                std::process::Command::new("open")
                    .arg(&path.to_string_lossy())
                    .spawn()
            }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let target_dir = if path.is_file() {
                path.parent().unwrap_or(path)
            } else {
                path
            };
            std::process::Command::new("xdg-open")
                .arg(target_dir.to_string_lossy().as_ref())
                .spawn()
        }
    };
    result
        .map(|_| ())
        .map_err(|_| "This file could not be shown in file manager.".to_string())
}

pub fn open_path_with_default_app(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err("This file could not be found.".to_string());
    }
    let result = {
        #[cfg(windows)]
        {
            // Spawn explorer.exe directly to open path with default system handler safely without cmd.exe
            std::process::Command::new("explorer")
                .arg(path.to_string_lossy().as_ref())
                .spawn()
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(path.to_string_lossy().as_ref())
                .spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(path.to_string_lossy().as_ref())
                .spawn()
        }
    };
    result
        .map(|_| ())
        .map_err(|_| "This file could not be opened with default application.".to_string())
}

#[tauri::command]
pub fn reveal_workspace(request: Option<Value>) -> Result<Value, String> {
    let workspace_id = crate::persist::body(&request)
        .and_then(|req| req.get("workspaceId"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let Some(path) = workspace_path(workspace_id) else {
        return Err("This folder could not be shown.".to_string());
    };
    if !Path::new(&path).is_dir() {
        return Err("This folder could not be shown.".to_string());
    }
    open_folder(&path)?;
    Ok(Value::Null)
}

fn is_unc_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.starts_with("\\\\") || trimmed.starts_with("//")
}

fn validate_safe_relative_path(rel: &str) -> Result<PathBuf, String> {
    if is_unc_path(rel) {
        return Err("Access denied: UNC paths are not allowed.".to_string());
    }
    let clean = rel.trim_start_matches(|c| c == '/' || c == '\\');
    let p = Path::new(clean);
    for comp in p.components() {
        match comp {
            std::path::Component::Prefix(_)
            | std::path::Component::RootDir
            | std::path::Component::ParentDir => {
                return Err("Access denied: invalid relative path.".to_string());
            }
            std::path::Component::Normal(_) | std::path::Component::CurDir => {}
        }
    }
    Ok(p.to_path_buf())
}

fn is_blocked_executable(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "exe" | "bat" | "cmd" | "com" | "ps1" | "vbs" | "js" | "msi" | "scr" | "hta" | "sh" | "app"
    )
}

fn allowed_file_ops_roots(workspace_id: &str) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if !workspace_id.is_empty() {
        if let Some(ws_path) = workspace_path(workspace_id) {
            if let Ok(canon) = PathBuf::from(ws_path).canonicalize() {
                roots.push(canon);
            }
        }
    }
    if let Ok(paths) = crate::persist::paths().lock() {
        for raw in paths.values() {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !is_unc_path(trimmed) {
                if let Ok(canon) = PathBuf::from(trimmed).canonicalize() {
                    roots.push(canon);
                }
            }
        }
    }
    if let Ok(canon) = crate::persist::roaming_app_dir().canonicalize() {
        roots.push(canon);
    }
    if let Ok(canon) = std::env::temp_dir().canonicalize() {
        roots.push(canon);
    }
    roots
}

pub(crate) fn resolve_confined_workspace_target(
    path_str: &str,
    workspace_id: &str,
    relative_path: &str,
    block_executables: bool,
) -> Result<PathBuf, String> {
    if !path_str.is_empty() {
        if is_unc_path(path_str) {
            return Err("Access denied: UNC paths are not allowed.".to_string());
        }
        let canon_target = Path::new(path_str)
            .canonicalize()
            .map_err(|_| "The file or folder does not exist on disk.".to_string())?;
        let roots = allowed_file_ops_roots(workspace_id);
        if !roots.iter().any(|root| canon_target.starts_with(root)) {
            return Err("Access denied: path is outside allowed workspace roots.".to_string());
        }
        if block_executables && is_blocked_executable(&canon_target) {
            return Err("Access denied: executable file types cannot be opened directly.".to_string());
        }
        return Ok(canon_target);
    }

    if !workspace_id.is_empty() {
        let Some(ws_path) = workspace_path(workspace_id) else {
            return Err("Workspace folder could not be found.".to_string());
        };
        if is_unc_path(&ws_path) {
            return Err("Access denied: UNC workspace paths are not allowed.".to_string());
        }
        let ws_root = PathBuf::from(ws_path);
        let canon_root = ws_root
            .canonicalize()
            .map_err(|_| "Workspace folder could not be found.".to_string())?;
        let joined = if relative_path.is_empty() {
            canon_root.clone()
        } else {
            let safe_rel = validate_safe_relative_path(relative_path)?;
            canon_root.join(safe_rel)
        };
        let canon_target = joined
            .canonicalize()
            .map_err(|_| "The file or folder does not exist on disk.".to_string())?;
        if !canon_target.starts_with(&canon_root) {
            return Err("Access denied: path is outside the workspace root.".to_string());
        }
        if block_executables && is_blocked_executable(&canon_target) {
            return Err("Access denied: executable file types cannot be opened directly.".to_string());
        }
        return Ok(canon_target);
    }

    Err("No valid file path provided.".to_string())
}

#[tauri::command]
pub fn reveal_file(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    use tauri_plugin_opener::OpenerExt;
    let req = crate::persist::body(&request);
    let path_str = req
        .and_then(|r| r.get("path").or_else(|| r.get("filePath")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let workspace_id = req
        .and_then(|r| r.get("workspaceId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let relative_path = req
        .and_then(|r| r.get("relativePath").or_else(|| r.get("candidate")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let target_path = resolve_confined_workspace_target(path_str, workspace_id, relative_path, false)?;

    if app.opener().reveal_item_in_dir(target_path.to_string_lossy().to_string()).is_err() {
        reveal_path_in_file_manager(&target_path)?;
    }

    Ok(Value::Null)
}

#[tauri::command]
pub fn open_file_default(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    use tauri_plugin_opener::OpenerExt;
    let req = crate::persist::body(&request);
    let path_str = req
        .and_then(|r| r.get("path").or_else(|| r.get("filePath")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let workspace_id = req
        .and_then(|r| r.get("workspaceId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let relative_path = req
        .and_then(|r| r.get("relativePath").or_else(|| r.get("candidate")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let target_path = resolve_confined_workspace_target(path_str, workspace_id, relative_path, true)?;

    if app.opener().open_path(target_path.to_string_lossy().to_string(), None::<&str>).is_err() {
        open_path_with_default_app(&target_path)?;
    }

    Ok(Value::Null)
}
