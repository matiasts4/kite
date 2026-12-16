use super::permissions::{
    default_kite_sqlite_paths, load_agent_metadata_from_sqlite, load_thread_context_from_sqlite,
    open_kite_sqlite_readonly, push_unique_root, McpCallContext, ToolPermissions,
};
use serde_json::Value;

pub(crate) fn env_opt_str(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub(crate) fn parse_authorized_roots_env(raw: &std::ffi::OsStr) -> Vec<std::path::PathBuf> {
    if let Some(text) = raw.to_str() {
        let trimmed = text.trim();
        if trimmed.starts_with('[') {
            if let Ok(entries) = serde_json::from_str::<Vec<String>>(trimmed) {
                return entries
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .map(std::path::PathBuf::from)
                    .collect();
            }
        }
    }
    std::env::split_paths(raw)
        .filter(|p| !p.as_os_str().is_empty())
        .collect()
}

pub(crate) fn is_usable_workspace_dir(path: &std::path::Path) -> bool {
    path.is_dir() && !super::host::is_plugin_config_directory(path)
}

pub(crate) fn lookup_workspace_folder_in_sqlite(db_path: &std::path::Path, workspace_id: &str) -> Option<String> {
    if workspace_id.trim().is_empty() || !db_path.is_file() {
        return None;
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(db_path, flags).ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(250));
    let folder: String = conn
        .query_row(
            "SELECT folder_path FROM workspaces WHERE id = ?1 LIMIT 1",
            rusqlite::params![workspace_id.trim()],
            |row| row.get(0),
        )
        .ok()?;
    let trimmed = folder.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = std::path::Path::new(trimmed);
    if is_usable_workspace_dir(path) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub(crate) fn is_argos_primary_agent_id_str(id: &str) -> bool {
    id.trim() == "a1111111-1111-4111-8111-111111111111"
}

pub(crate) fn lookup_all_workspace_folders_in_sqlite(db_path: &std::path::Path) -> Vec<String> {
    if !db_path.is_file() {
        return Vec::new();
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(conn) = rusqlite::Connection::open_with_flags(db_path, flags) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(250));
    let Ok(mut stmt) = conn.prepare("SELECT folder_path FROM workspaces") else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for folder in rows.flatten() {
        let trimmed = folder.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = std::path::Path::new(trimmed);
        if is_usable_workspace_dir(path) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub(crate) fn lookup_workspace_folder_by_id(workspace_id: &str) -> Option<String> {
    default_kite_sqlite_paths()
        .into_iter()
        .find_map(|db| lookup_workspace_folder_in_sqlite(&db, workspace_id))
}

pub(crate) fn infer_root_from_tool_args(args: &Value) -> Option<String> {
    let mut candidates: Vec<&str> = Vec::new();
    if let Some(arr) = args.get("queries").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.get("path").and_then(Value::as_str) {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args.get("paths").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.as_str() {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args.get("outlines").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.as_str() {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args.get("slices").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.get("path").and_then(Value::as_str) {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args
        .get("lineRanges")
        .or_else(|| args.get("line_ranges"))
        .and_then(Value::as_array)
    {
        for item in arr {
            if let Some(raw) = item.as_str() {
                if let Some(parsed) = kite_ctx::parse_line_range_spec(raw) {
                    let p = std::path::Path::new(&parsed.path);
                    if p.is_absolute() {
                        let start = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
                        if let Some(found) = find_git_root_or_dir(start) {
                            return Some(found);
                        }
                    }
                }
            }
        }
    }
    if let Some(arr) = args.get("commands").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.get("cwd").and_then(Value::as_str) {
                candidates.push(p);
            }
        }
    }
    for raw in candidates {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = std::path::Path::new(trimmed);
        if !p.is_absolute() {
            continue;
        }
        let start = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
        if let Some(found) = find_git_root_or_dir(start) {
            return Some(found);
        }
    }
    None
}

pub(crate) fn find_git_root_or_dir(start: &std::path::Path) -> Option<String> {
    if !is_usable_workspace_dir(start) {
        return None;
    }
    let mut cur = Some(start);
    for _ in 0..12 {
        let Some(dir) = cur else {
            break;
        };
        if dir.join(".git").exists() && is_usable_workspace_dir(dir) {
            return Some(dir.to_string_lossy().to_string());
        }
        cur = dir.parent();
    }
    Some(start.to_string_lossy().to_string())
}

pub(crate) fn resolve_mcp_default_cwd_with<F>(
    args: &Value,
    perms: &ToolPermissions,
    env_workspace_dirs: &[Option<String>],
    env_workspace_ids: &[Option<String>],
    current_dir: Option<&std::path::Path>,
    lookup_ws: F,
) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    if let Some(explicit) = args
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(explicit.to_string());
    }
    let is_allowed_dir = |candidate: &str| -> bool {
        let p = std::path::Path::new(candidate);
        is_usable_workspace_dir(p) && perms.validate_path_against_places(candidate).is_ok()
    };
    for candidate in env_workspace_dirs.iter().flatten() {
        let trimmed = candidate.trim();
        if !trimmed.is_empty() && is_allowed_dir(trimmed) {
            return Some(trimmed.to_string());
        }
    }
    for root in &perms.authorized_roots {
        if is_usable_workspace_dir(root) {
            return Some(root.to_string_lossy().to_string());
        }
    }
    for ws_id in env_workspace_ids.iter().flatten() {
        let trimmed = ws_id.trim();
        if trimmed.is_empty() {
            continue;
        }
        if is_allowed_dir(trimmed) {
            return Some(trimmed.to_string());
        }
        if let Some(folder) = lookup_ws(trimmed) {
            if is_allowed_dir(&folder) {
                return Some(folder);
            }
        }
    }
    if let Some(cur) = current_dir {
        let cur_str = cur.to_string_lossy();
        if is_usable_workspace_dir(cur) && perms.validate_path_against_places(&cur_str).is_ok() {
            return None;
        }
    }
    infer_root_from_tool_args(args).filter(|cand| is_allowed_dir(cand))
}

pub(crate) fn resolve_mcp_default_cwd_with_context(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Option<String> {
    let db_paths: Vec<std::path::PathBuf> = match kite_db_path {
        Some(p) => vec![p.to_path_buf()],
        None => default_kite_sqlite_paths(),
    };
    let thread_ws_id = ctx.session_id.as_deref().and_then(|sid| {
        db_paths
            .iter()
            .find_map(|db| load_thread_context_from_sqlite(db, sid))
            .and_then(|t| t.workspace_id)
    });
    let env_dirs = [
        ctx.workspace_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        env_opt_str("KITE_WORKSPACE_DIR"),
        env_opt_str("KITE_WORKSPACE_PATH"),
        env_opt_str("KITE_CWD"),
    ];
    let env_ids = [
        ctx.workspace_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        thread_ws_id,
        env_opt_str("KITE_WORKSPACE_ID"),
        env_opt_str("KITE_PROJECT"),
    ];
    let current = std::env::current_dir().ok();
    resolve_mcp_default_cwd_with(
        args,
        perms,
        &env_dirs,
        &env_ids,
        current.as_deref(),
        |id| {
            if let Some(db) = kite_db_path {
                lookup_workspace_folder_in_sqlite(db, id)
            } else {
                lookup_workspace_folder_by_id(id)
            }
        },
    )
}
