//! File and folder reveal / open operations for workspaces and file trees.

use serde_json::Value;
use std::path::{Path, PathBuf};

use crate::persist::workspace_path;

pub(crate) fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

pub fn open_folder(path: &str) -> Result<(), String> {
    let clean = strip_windows_verbatim_prefix(Path::new(path));
    let result = {
        #[cfg(windows)]
        {
            crate::hidden_exec::hidden_command("explorer")
                .arg(clean.as_os_str())
                .spawn()
        }
        #[cfg(target_os = "macos")]
        {
            crate::hidden_exec::hidden_command("open")
                .arg(clean.as_os_str())
                .spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            crate::hidden_exec::hidden_command("xdg-open")
                .arg(clean.as_os_str())
                .spawn()
        }
    };
    result
        .map(|_| ())
        .map_err(|_| "This folder could not be shown.".to_string())
}

pub fn reveal_path_in_file_manager(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err("This file or folder could not be found.".to_string());
    }
    let clean = strip_windows_verbatim_prefix(path);
    let result = {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut cmd = crate::hidden_exec::hidden_command("explorer");
            if path.is_file() {
                // Explorer uses custom command-line parsing: /select,"C:\path with spaces\file.ext".
                let escaped = clean.to_string_lossy().replace('"', "");
                cmd.raw_arg(format!("/select,\"{escaped}\"")).spawn()
            } else {
                cmd.arg(clean.as_os_str()).spawn()
            }
        }
        #[cfg(target_os = "macos")]
        {
            if path.is_file() {
                crate::hidden_exec::hidden_command("open")
                    .args(["-R", &clean.to_string_lossy()])
                    .spawn()
            } else {
                crate::hidden_exec::hidden_command("open")
                    .arg(clean.as_os_str())
                    .spawn()
            }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let target_dir = if path.is_file() {
                clean.parent().unwrap_or(&clean)
            } else {
                &clean
            };
            crate::hidden_exec::hidden_command("xdg-open")
                .arg(target_dir.as_os_str())
                .spawn()
        }
    };
    result
        .map(|_| ())
        .map_err(|_| "This file or folder could not be shown in file manager.".to_string())
}

pub fn open_path_with_default_app(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err("This file could not be found.".to_string());
    }
    let clean = strip_windows_verbatim_prefix(path);
    let result = {
        #[cfg(windows)]
        {
            // Spawn explorer.exe directly to open path with default system handler safely without cmd.exe
            crate::hidden_exec::hidden_command("explorer")
                .arg(clean.as_os_str())
                .spawn()
        }
        #[cfg(target_os = "macos")]
        {
            crate::hidden_exec::hidden_command("open")
                .arg(clean.as_os_str())
                .spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            crate::hidden_exec::hidden_command("xdg-open")
                .arg(clean.as_os_str())
                .spawn()
        }
    };
    result
        .map(|_| ())
        .map_err(|_| "This file could not be opened with default application.".to_string())
}

#[tauri::command]
pub async fn reveal_workspace(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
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

fn resolve_in_workspace_root(
    canon_root: &Path,
    safe_rel: &Path,
    raw_relative: &str,
) -> Option<PathBuf> {
    let joined = if raw_relative.is_empty() {
        canon_root.to_path_buf()
    } else {
        canon_root.join(safe_rel)
    };
    if let Ok(canon) = joined.canonicalize() {
        if canon.starts_with(canon_root) {
            return Some(canon);
        }
    }
    if !raw_relative.is_empty() {
        if let Some((located, _, _)) =
            crate::files::locate_candidate_with_root(canon_root, raw_relative)
        {
            if located.starts_with(canon_root) {
                return Some(located);
            }
        }
    }
    None
}

fn has_control_chars(raw: &str) -> bool {
    raw.chars().any(|c| matches!(c, '\0' | '\r' | '\n'))
}

fn canonicalize_local_non_unc(path_str: &str) -> Result<PathBuf, String> {
    if is_unc_path(path_str) {
        return Err("Access denied: UNC paths are not allowed.".to_string());
    }
    if has_control_chars(path_str) {
        return Err("Access denied: invalid characters in path.".to_string());
    }
    let trimmed_slash = path_str.trim_end_matches(|c| c == '/' || c == '\\');
    let canon_target = Path::new(path_str)
        .canonicalize()
        .or_else(|_| {
            if !trimmed_slash.is_empty() && !trimmed_slash.ends_with(':') {
                Path::new(trimmed_slash).canonicalize()
            } else {
                Err(std::io::Error::from(std::io::ErrorKind::NotFound))
            }
        })
        .map_err(|_| "The file or folder does not exist on disk.".to_string())?;
    let clean = strip_windows_verbatim_prefix(&canon_target);
    let clean_str = clean.to_string_lossy();
    if is_unc_path(&clean_str) {
        return Err("Access denied: UNC paths are not allowed.".to_string());
    }
    if has_control_chars(&clean_str) {
        return Err("Access denied: invalid characters in path.".to_string());
    }
    Ok(canon_target)
}

/// Resolves a target for revealing in the OS file manager (`explorer`, `open -R`, `xdg-open`).
///
/// Absolute local paths outside registered workspace roots are intentionally allowed here so
/// users can locate files from sibling projects or external artifacts linked in chat.
/// UNC/device paths, post-canonicalization UNC redirects, control characters, and escaping
/// relative paths remain blocked. Operations that open/execute files or serve them over HTTP
/// (`open_file_default`, `start_local_html_preview`) must keep using
/// [`resolve_confined_workspace_target`].
pub(crate) fn resolve_reveal_target(
    path_str: &str,
    workspace_id: &str,
    relative_path: &str,
) -> Result<PathBuf, String> {
    if !path_str.is_empty() {
        let canon_target = canonicalize_local_non_unc(path_str)?;
        if !canon_target.is_file() && !canon_target.is_dir() {
            return Err("The file or folder does not exist on disk.".to_string());
        }
        return Ok(canon_target);
    }
    resolve_confined_workspace_target("", workspace_id, relative_path, false)
}

pub(crate) fn resolve_confined_workspace_target(
    path_str: &str,
    workspace_id: &str,
    relative_path: &str,
    block_executables: bool,
) -> Result<PathBuf, String> {
    if !path_str.is_empty() {
        let canon_target = canonicalize_local_non_unc(path_str)?;
        let roots = allowed_file_ops_roots(workspace_id);
        if !roots.iter().any(|root| canon_target.starts_with(root)) {
            return Err("Access denied: path is outside allowed workspace roots.".to_string());
        }
        if block_executables && is_blocked_executable(&canon_target) {
            return Err("Access denied: executable file types cannot be opened directly.".to_string());
        }
        return Ok(canon_target);
    }

    let safe_rel = if relative_path.is_empty() {
        PathBuf::new()
    } else {
        validate_safe_relative_path(relative_path)?
    };

    let mut had_workspace = false;
    if !workspace_id.is_empty() {
        if let Some(ws_path) = workspace_path(workspace_id) {
            had_workspace = true;
            if is_unc_path(&ws_path) {
                return Err("Access denied: UNC workspace paths are not allowed.".to_string());
            }
            if let Ok(canon_root) = PathBuf::from(&ws_path).canonicalize() {
                if let Some(canon_target) =
                    resolve_in_workspace_root(&canon_root, &safe_rel, relative_path)
                {
                    if block_executables && is_blocked_executable(&canon_target) {
                        return Err("Access denied: executable file types cannot be opened directly.".to_string());
                    }
                    return Ok(canon_target);
                }
            }
        }
    }

    if !relative_path.is_empty() {
        let sibling_roots: Vec<PathBuf> = crate::persist::paths()
            .lock()
            .map(|paths| {
                paths
                    .iter()
                    .filter(|(id, raw)| {
                        id.as_str() != workspace_id
                            && !raw.trim().is_empty()
                            && !is_unc_path(raw)
                    })
                    .filter_map(|(_, raw)| PathBuf::from(raw.trim()).canonicalize().ok())
                    .collect()
            })
            .unwrap_or_default();
        for canon_root in sibling_roots {
            if let Some(canon_target) =
                resolve_in_workspace_root(&canon_root, &safe_rel, relative_path)
            {
                if block_executables && is_blocked_executable(&canon_target) {
                    return Err("Access denied: executable file types cannot be opened directly.".to_string());
                }
                return Ok(canon_target);
            }
        }
    }

    if had_workspace || !relative_path.is_empty() {
        return Err("The file or folder does not exist on disk.".to_string());
    }
    Err("No valid file path provided.".to_string())
}

#[tauri::command]
pub async fn reveal_file(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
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

        let target_path = resolve_reveal_target(path_str, workspace_id, relative_path)?;

        #[cfg(windows)]
        {
            let _ = app;
            reveal_path_in_file_manager(&target_path)?;
        }
        #[cfg(not(windows))]
        {
            use tauri_plugin_opener::OpenerExt;
            let clean = strip_windows_verbatim_prefix(&target_path);
            if app.opener().reveal_item_in_dir(clean.to_string_lossy().to_string()).is_err() {
                reveal_path_in_file_manager(&target_path)?;
            }
        }

        Ok(Value::Null)
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
pub async fn open_file_default(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
        let clean = strip_windows_verbatim_prefix(&target_path);

        if app.opener().open_path(clean.to_string_lossy().to_string(), None::<&str>).is_err() {
            open_path_with_default_app(&target_path)?;
        }

        Ok(Value::Null)
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}
