use serde_json::{json, Value};

use crate::dispatch::address::is_caller_endpoint;
use crate::dispatch::policy::{ChildrenMode, RunInput, SendInput, Service, WaitInput};
use crate::dispatch::port::Port;
use crate::dispatch::presence::PresenceState;
use crate::dispatch::types::{exit_code, Caller, DispatchError, Family, Receipt, ReceiptStatus};
use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpProfile {
    Full,
    DispatchOnly,
    None,
}

/// Pure helper backing [`mcp_entry_for_profile`] for deterministic testing without mutating env vars.
pub fn mcp_entry_for_profile_with_http(
    profile: McpProfile,
    hub_info: Option<(u16, &str)>,
    use_http_hub: bool,
) -> Option<Value> {
    if profile == McpProfile::None {
        return None;
    }
    if use_http_hub {
        if let Some((port, token)) = hub_info {
            let trimmed = token.trim();
            if port > 0 && !trimmed.is_empty() {
                return Some(json!({
                    "type": "http",
                    "url": format!("http://127.0.0.1:{port}/mcp"),
                    "headers": {
                        "Authorization": format!("Bearer {trimmed}")
                    }
                }));
            }
        }
    }
    Some(json!({
        "command": "kite",
        "args": ["dispatch", "mcp"]
    }))
}

/// Returns `true` unless `KITE_MCP_HTTP_HUB=0` or `RuntimeResourceSettings.mcp_http_hub_enabled` is `false`.
pub fn use_mcp_http_hub_by_default() -> bool {
    if std::env::var("KITE_MCP_HTTP_HUB")
        .ok()
        .as_deref()
        .map(str::trim)
        == Some("0")
    {
        return false;
    }
    crate::native_agent::load_runtime_resource_settings().mcp_http_hub_enabled
}

fn external_mcp_proxy_pool_env_enabled_with(raw_opt: Option<&str>) -> bool {
    let Some(raw) = raw_opt else {
        return true;
    };
    !matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "0" | "false" | "no" | "off"
    )
}

fn external_mcp_proxy_pool_env_enabled() -> bool {
    let raw = std::env::var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP").ok();
    external_mcp_proxy_pool_env_enabled_with(raw.as_deref())
}

/// Returns `true` when external stdio MCP proxy wrapping is enabled by default
/// (HTTP hub is active and `KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP` is not opted out).
pub fn external_mcp_proxy_wrapping_enabled() -> bool {
    use_mcp_http_hub_by_default() && external_mcp_proxy_pool_env_enabled()
}

/// Returns `true` when global `~/.gemini/` config sync is permitted for this build.
/// Release builds (`!is_debug_build`) always return `true`; Debug builds return `true`
/// only when `dev_override` (`KITE_DEV_SYNC_GLOBAL_MCP`) is `"1"|"true"|"yes"|"on"`.
pub fn should_sync_global_antigravity_configs_with(
    is_debug_build: bool,
    dev_override: Option<&str>,
) -> bool {
    if !is_debug_build {
        return true;
    }
    dev_override.is_some_and(|raw| {
        matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

/// Returns `true` when global `~/.gemini/` config writes are allowed in the current build.
pub fn should_sync_global_antigravity_configs() -> bool {
    let dev_override = std::env::var("KITE_DEV_SYNC_GLOBAL_MCP").ok();
    should_sync_global_antigravity_configs_with(cfg!(debug_assertions), dev_override.as_deref())
}

fn is_kite_self_command(command: &str) -> bool {
    let base = std::path::Path::new(command.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        "kite" | "kite.exe" | "kite.cmd" | "kite-code" | "kite-code.exe"
    )
}

/// Wraps an external stdio `mcpServers` entry to route through `kite_bin mcp-proxy --name <hub_name> -- <orig_cmd> ...`.
/// Returns `None` if the entry is non-stdio, already wrapped, or invokes `kite` itself.
pub fn wrap_stdio_mcp_entry_for_proxy(
    server_name: &str,
    hub_name: &str,
    entry: &Value,
    kite_bin: &std::path::Path,
) -> Option<Value> {
    if server_name.eq_ignore_ascii_case("kite-dispatch") || hub_name.trim().is_empty() {
        return None;
    }
    let obj = entry.as_object()?;
    if obj.get("url").is_some_and(|v| !v.is_null())
        || obj.get("serverUrl").is_some_and(|v| !v.is_null())
    {
        return None;
    }
    match obj.get("type") {
        None | Some(Value::Null) => {}
        Some(Value::String(t)) if t.trim().eq_ignore_ascii_case("stdio") => {}
        Some(_) => return None,
    }
    let orig_cmd = obj
        .get("command")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())?;
    if is_kite_self_command(orig_cmd) {
        return None;
    }
    let orig_args: Vec<Value> = match obj.get("args") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(arr)) => arr.clone(),
        Some(_) => return None,
    };
    if orig_args
        .first()
        .and_then(Value::as_str)
        .is_some_and(|a| a.trim() == "mcp-proxy")
    {
        return None;
    }

    let mut wrapped_args = Vec::with_capacity(5 + orig_args.len());
    wrapped_args.push(Value::String("mcp-proxy".to_string()));
    wrapped_args.push(Value::String("--name".to_string()));
    wrapped_args.push(Value::String(hub_name.to_string()));
    wrapped_args.push(Value::String("--".to_string()));
    wrapped_args.push(Value::String(orig_cmd.to_string()));
    wrapped_args.extend(orig_args);

    let mut next = obj.clone();
    next.insert(
        "command".to_string(),
        Value::String(kite_bin.to_string_lossy().into_owned()),
    );
    next.insert("args".to_string(), Value::Array(wrapped_args));
    Some(Value::Object(next))
}

/// Unwraps a previously proxy-wrapped stdio `mcpServers` entry back to its original `command` and `args`.
/// Returns `None` if the entry does not match `["mcp-proxy", "--name", _, "--", orig_cmd, ...orig_args]`.
pub fn unwrap_stdio_mcp_entry_from_proxy(entry: &Value) -> Option<Value> {
    let obj = entry.as_object()?;
    let args = obj.get("args").and_then(Value::as_array)?;
    if args.len() < 5
        || args[0].as_str() != Some("mcp-proxy")
        || args[1].as_str() != Some("--name")
        || args[2].as_str().is_none_or(|s| s.trim().is_empty())
        || args[3].as_str() != Some("--")
    {
        return None;
    }
    let orig_cmd = args[4]
        .as_str()
        .filter(|s| !s.trim().is_empty())?;
    let orig_args: Vec<Value> = args[5..].to_vec();

    let mut next = obj.clone();
    next.insert("command".to_string(), Value::String(orig_cmd.to_string()));
    next.insert("args".to_string(), Value::Array(orig_args));
    Some(Value::Object(next))
}

fn sync_external_mcp_proxy_file(
    path: &std::path::Path,
    plugin_prefix: Option<&str>,
    kite_bin: &std::path::Path,
    enabled: bool,
) -> usize {
    if !path.is_file() {
        return 0;
    }
    let Ok(raw) = std::fs::read_to_string(path) else {
        return 0;
    };
    let Ok(mut root) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return 0;
    };
    let Some(root_obj) = root.as_object_mut() else {
        return 0;
    };

    let mut changed_count = 0usize;
    for key in ["mcpServers", "mcp_servers"] {
        let Some(servers) = root_obj.get_mut(key).and_then(Value::as_object_mut) else {
            continue;
        };
        let names: Vec<String> = servers.keys().cloned().collect();
        for server_name in names {
            let Some(entry) = servers.get(&server_name) else {
                continue;
            };
            let updated = if enabled {
                let hub_name = match plugin_prefix {
                    Some(prefix) => format!("{prefix}_{server_name}"),
                    None => server_name.clone(),
                };
                wrap_stdio_mcp_entry_for_proxy(&server_name, &hub_name, entry, kite_bin)
            } else {
                unwrap_stdio_mcp_entry_from_proxy(entry)
            };
            if let Some(next_entry) = updated {
                servers.insert(server_name, next_entry);
                changed_count += 1;
            }
        }
    }

    if changed_count > 0 {
        if let Ok(serialized) = serde_json::to_string_pretty(&root) {
            if write_if_changed_status(path, &serialized) {
                return changed_count;
            }
        }
        return 0;
    }
    0
}

/// Scans Antigravity/Gemini MCP configs under `home` and wraps (when `enabled == true`)
/// or unwraps (when `enabled == false`) external stdio MCP entries to route through `kite_bin mcp-proxy`.
pub fn sync_external_mcp_proxy_configs_at(
    home: &std::path::Path,
    kite_bin: &std::path::Path,
    enabled: bool,
) -> usize {
    let gemini_dir = home.join(".gemini");
    let mut total = 0usize;

    total += sync_external_mcp_proxy_file(
        &gemini_dir.join("config").join("mcp_config.json"),
        None,
        kite_bin,
        enabled,
    );
    total += sync_external_mcp_proxy_file(
        &gemini_dir.join("settings.json"),
        None,
        kite_bin,
        enabled,
    );

    let plugins_dir = gemini_dir.join("config").join("plugins");
    if let Ok(entries) = std::fs::read_dir(&plugins_dir) {
        let mut plugin_dirs: Vec<(String, std::path::PathBuf)> = entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if !path.is_dir() {
                    return None;
                }
                let dir_name = entry.file_name().to_string_lossy().into_owned();
                if dir_name.eq_ignore_ascii_case("kite-dispatch") {
                    return None;
                }
                Some((dir_name, path))
            })
            .collect();
        plugin_dirs.sort_by(|a, b| a.0.cmp(&b.0));
        for (dir_name, plugin_path) in plugin_dirs {
            total += sync_external_mcp_proxy_file(
                &plugin_path.join("mcp_config.json"),
                Some(&dir_name),
                kite_bin,
                enabled,
            );
        }
    }

    total
}

fn resolve_existing_kite_cli_bin() -> Option<std::path::PathBuf> {
    let console_name = if cfg!(windows) { "kite.exe" } else { "kite" };
    let roaming_bin = crate::persist::roaming_app_dir()
        .join("bin")
        .join(console_name);
    if roaming_bin.is_file() {
        return Some(roaming_bin);
    }
    if !running_under_test() {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(sibling) = exe.parent().map(|dir| dir.join(console_name)) {
                if sibling.is_file() {
                    return Some(sibling);
                }
            }
        }
    }
    None
}

/// Builds the `mcpServers["kite-dispatch"]` JSON config entry for the requested [`McpProfile`].
///
/// Emits `{ "type": "http", "url": "http://127.0.0.1:<port>/mcp", "headers": { "Authorization": "Bearer <token>" } }`
/// when `hub_info` is `Some` and [`use_mcp_http_hub_by_default()`] is `true`, falls back to
/// `{ "command": "kite", "args": ["dispatch", "mcp"] }` otherwise, or returns `None` for [`McpProfile::None`].
pub fn mcp_entry_for_profile(
    profile: McpProfile,
    hub_info: Option<(u16, &str)>,
) -> Option<Value> {
    mcp_entry_for_profile_with_http(profile, hub_info, use_mcp_http_hub_by_default())
}

fn read_disk_mcp_hub_info() -> Option<(u16, String)> {
    let path = crate::persist::roaming_app_dir().join("mcp-hub.json");
    let bytes = std::fs::read(path).ok()?;
    let parsed = serde_json::from_slice::<Value>(&bytes).ok()?;
    let token = parsed.get("token").and_then(Value::as_str)?.trim().to_string();
    if token.is_empty() {
        return None;
    }
    let port = parsed
        .get("url")
        .and_then(Value::as_str)
        .and_then(|url| url.rsplit(':').next())
        .and_then(|tail| tail.split('/').next())
        .and_then(|raw| raw.parse::<u16>().ok())
        .or_else(|| parsed.get("port").and_then(Value::as_u64).map(|p| p as u16))
        .filter(|&p| p > 0)?;
    Some((port, token))
}

pub fn check_token(expected: &str, presented: &str) -> bool { !expected.is_empty() && bool::from(subtle::ConstantTimeEq::ct_eq(expected.as_bytes(), presented.as_bytes())) }

pub fn offline_receipt(id: &str, op: &str) -> Receipt {
    Receipt::new(
        id,
        op,
        ReceiptStatus::Failed,
        "",
        false,
        None,
        Some(DispatchError::RuntimeOffline.code().into()),
    )
}

pub fn bad_token_receipt(id: &str, op: &str) -> Receipt {
    Receipt::new(
        id,
        op,
        ReceiptStatus::Rejected,
        "",
        false,
        None,
        Some("bad_token".into()),
    )
}

pub(super) fn inherited_parent(explicit: Option<&String>, from: &str) -> Option<String> {
    if let Some(parent) = explicit.filter(|value| !value.is_empty()) {
        return Some(parent.clone());
    }
    if is_caller_endpoint(from) {
        Some(from.to_string())
    } else {
        None
    }
}

pub(super) fn is_test_binary_path(exe: &std::path::Path) -> bool {
    let in_deps = exe
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("deps"));
    let test_stem = exe
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|stem| {
            stem.starts_with("kite_code-")
                || (stem.starts_with("kite-") && stem != "kite-code")
        });
    in_deps || test_stem
}

pub(super) fn running_under_test() -> bool {
    if cfg!(test) {
        return true;
    }
    std::env::current_exe()
        .map(|exe| is_test_binary_path(&exe))
        .unwrap_or(false)
}

fn shim_matches_metadata(src: &std::fs::Metadata, dest: &std::fs::Metadata) -> bool {
    if src.len() != dest.len() {
        return false;
    }
    match (src.modified(), dest.modified()) {
        (Ok(s_mod), Ok(d_mod)) => s_mod <= d_mod,
        _ => false,
    }
}

pub(crate) fn write_shim_to_dir(dir: &std::path::Path, current_exe: &std::path::Path) {
    let _ = std::fs::create_dir_all(dir);
    let console_name = if cfg!(windows) { "kite.exe" } else { "kite" };
    let sibling_console = current_exe.parent().map(|parent| parent.join(console_name));
    let target_exe = if let Some(src) = sibling_console.filter(|path| path.is_file()) {
        let dest = dir.join(console_name);
        if dest != src {
            let needs_copy = match (std::fs::metadata(&src), std::fs::metadata(&dest)) {
                (Ok(s), Ok(d)) => !shim_matches_metadata(&s, &d),
                (Ok(_), Err(_)) => true,
                _ => false,
            };
            if needs_copy {
                let tmp = dir.join(format!("{console_name}.tmp"));
                if std::fs::copy(&src, &tmp).is_ok() && std::fs::rename(&tmp, &dest).is_err() {
                    let _ = std::fs::remove_file(&tmp);
                    let _ = std::fs::copy(&src, &dest);
                }
            }
        }
        if dest.is_file() {
            dest
        } else {
            src
        }
    } else {
        current_exe.to_path_buf()
    };

    #[cfg(windows)]
    {
        let script = format!("@echo off\r\n\"{}\" %*\r\n", target_exe.display());
        let _ = std::fs::write(dir.join("kite.cmd"), script);
    }
    #[cfg(not(windows))]
    {
        let path = dir.join("kite");
        if path != target_exe {
            let script = format!("#!/usr/bin/env sh\nexec \"{}\" \"$@\"\n", target_exe.display());
            let _ = std::fs::write(&path, script);
        }
    }
}

/// Writes `kite.cmd` (and copies companion console `kite.exe`) next to app data so a terminal can call `kite` with synchronous stdio,
/// and ensures the shim `bin` folder is registered on Windows User `PATH`.
pub fn install_kite_shim() -> std::path::PathBuf {
    let dir = crate::persist::roaming_app_dir().join("bin");
    if running_under_test() {
        return dir;
    }
    if let Ok(exe) = std::env::current_exe() {
        write_shim_to_dir(&dir, &exe);
    }
    let _ = crate::user_path::ensure_kite_bin_on_user_path(&dir);
    dir
}

pub(super) fn user_home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
}

pub(super) fn existing_skill_roots(home: &std::path::Path) -> Vec<std::path::PathBuf> {
    [
        home.join(".claude").join("skills"),
        home.join(".grok").join("skills"),
        home.join(".codex").join("skills"),
        home.join(".cursor").join("skills"),
        home.join(".gemini").join("antigravity-cli").join("skills"),
        home.join(".gemini").join("antigravity").join("skills"),
        home.join(".gemini").join("skills"),
        home.join(".agents").join("skills"),
        home.join(".config").join("agents").join("skills"),
        home.join(".config").join("opencode").join("skills"),
        home.join(".copilot").join("skills"),
        home.join(".kimi").join("skills"),
        home.join(".amp").join("skills"),
        home.join(".config").join("amp").join("skills"),
        home.join(".factory").join("skills"),
        home.join(".droid").join("skills"),
    ]
    .into_iter()
    .filter(|root| root.is_dir())
    .collect()
}

/// Copies the manual into each existing user skill root as `kite-dispatch/SKILL.md`.
/// A missing root is left untouched.
#[allow(dead_code)]
pub(crate) fn copy_skill_into_existing_roots(home: &std::path::Path, text: &str) {
    for root in existing_skill_roots(home) {
        let dest = root.join("kite-dispatch");
        if std::fs::create_dir_all(&dest).is_ok() {
            let _ = std::fs::write(dest.join("SKILL.md"), text);
        }
    }
}

/// Removes legacy loose `kite-dispatch/SKILL.md` files (and the `kite-dispatch`
/// directory if empty) across all 16 global skill roots under `home`.
pub fn cleanup_legacy_dispatch_skills(home: &std::path::Path) {
    for root in existing_skill_roots(home) {
        let dir = root.join("kite-dispatch");
        let skill_file = dir.join("SKILL.md");
        if skill_file.is_file() {
            let _ = std::fs::remove_file(&skill_file);
        }
        if dir.is_dir() {
            let _ = std::fs::remove_dir(&dir);
        }
    }
}

fn write_if_changed_status(path: &std::path::Path, content: &str) -> bool {
    if path.is_file() {
        if let Ok(existing) = std::fs::read_to_string(path) {
            if existing == content {
                return true;
            }
        }
    }
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    std::fs::write(path, content).is_ok()
}

fn write_if_changed(path: &std::path::Path, content: &str) {
    let _ = write_if_changed_status(path, content);
}

fn default_antigravity_eager_tools() -> Value {
    json!({
        "kite_batch_search": { "eager": true },
        "kite_outline": { "eager": true },
        "kite_read_slices": { "eager": true },
        "kite_run_checks": { "eager": true },
        "kite_ctx": { "eager": true }
    })
}

fn apply_antigravity_tools_to_entry(entry: &Value, preserved_tools: Option<Value>) -> Value {
    let mut agy_entry = entry.clone();
    let lazy_loading = std::env::var("KITE_MCP_TOOL_LOADING")
        .ok()
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("lazy"));
    if let Some(obj) = agy_entry.as_object_mut() {
        if let Some(tools) = preserved_tools {
            obj.insert("tools".to_string(), tools);
        } else if !lazy_loading {
            obj.insert("tools".to_string(), default_antigravity_eager_tools());
        }
    }
    agy_entry
}

/// Returns `true` only when `KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP` is explicitly
/// set to `1|true|yes|on`. Default `false` avoids double-registering `kite-dispatch`
/// (as `kite-dispatch` + `kite-dispatch_kite-dispatch`) when ACP injects it per-session.
fn should_install_global_agy_dispatch_plugin_mcp() -> bool {
    std::env::var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP")
        .ok()
        .is_some_and(|raw| {
            matches!(
                raw.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
}

/// Directly updates `home/.gemini/config/plugins/kite-dispatch/mcp_config.json` with the active
/// loopback MCP HTTP Hub `(port, token)` when `kite-dispatch` is already present in `mcpServers`
/// or `KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP` opt-in is enabled, preserving any existing `"tools"`
/// eager map and sibling `"mcpServers"` entries without being gated by `OnceLock`.
pub fn sync_antigravity_mcp_http_hub_config_at(
    home: &std::path::Path,
    port: u16,
    token: &str,
) -> bool {
    if !use_mcp_http_hub_by_default() {
        return false;
    }
    let Some(entry) = mcp_entry_for_profile_with_http(McpProfile::Full, Some((port, token)), true)
    else {
        return false;
    };
    if entry.get("type").and_then(Value::as_str) != Some("http") {
        return false;
    }
    let mcp_config_path = home
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("kite-dispatch")
        .join("mcp_config.json");
    let mut root: Value = if mcp_config_path.is_file() {
        std::fs::read_to_string(&mcp_config_path)
            .ok()
            .and_then(|raw| serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok())
            .unwrap_or_else(|| json!({}))
    } else {
        json!({})
    };
    if !root.is_object() {
        root = json!({});
    }
    let has_existing_dispatch = root
        .get("mcpServers")
        .and_then(Value::as_object)
        .is_some_and(|servers| servers.contains_key("kite-dispatch"));
    if !has_existing_dispatch && !should_install_global_agy_dispatch_plugin_mcp() {
        return false;
    }
    let servers_val = root
        .as_object_mut()
        .expect("object")
        .entry("mcpServers")
        .or_insert_with(|| json!({}));
    if !servers_val.is_object() {
        *servers_val = json!({});
    }
    let servers_obj = servers_val.as_object_mut().expect("mcpServers object");
    let preserved_tools = servers_obj
        .get("kite-dispatch")
        .and_then(|existing| existing.get("tools"))
        .filter(|v| !v.is_null())
        .cloned();
    let agy_entry = apply_antigravity_tools_to_entry(&entry, preserved_tools);
    servers_obj.insert("kite-dispatch".to_string(), agy_entry);
    let Ok(serialized) = serde_json::to_string_pretty(&root) else {
        return false;
    };
    write_if_changed_status(&mcp_config_path, &serialized)
}

/// Directly updates `~/.gemini/config/plugins/kite-dispatch/mcp_config.json` whenever the
/// loopback MCP HTTP Hub binds or rotates `(port, token)`.
pub fn sync_antigravity_mcp_http_hub_config(port: u16, token: &str) -> bool {
    if running_under_test() || !should_sync_global_antigravity_configs() {
        return false;
    }
    let Some(home) = user_home_dir() else {
        return false;
    };
    sync_antigravity_mcp_http_hub_config_at(&home, port, token)
}

fn collapse_excess_blank_lines(raw: &str) -> String {
    let mut out_lines: Vec<&str> = Vec::new();
    let mut consecutive_blank = 0usize;
    for line in raw.lines() {
        if line.trim().is_empty() {
            consecutive_blank += 1;
            if consecutive_blank <= 1 && !out_lines.is_empty() {
                out_lines.push("");
            }
        } else {
            consecutive_blank = 0;
            out_lines.push(line);
        }
    }
    while out_lines.last().is_some_and(|l| l.trim().is_empty()) {
        out_lines.pop();
    }
    out_lines.join("\n")
}

fn strip_managed_marker_blocks(existing: &str, start_marker: &str, end_marker: &str) -> String {
    let mut cleaned = String::with_capacity(existing.len());
    let mut cursor = 0usize;
    while let Some(rel_start) = existing[cursor..].find(start_marker) {
        let start_idx = cursor + rel_start;
        cleaned.push_str(&existing[cursor..start_idx]);
        let after_start = start_idx + start_marker.len();
        if let Some(rel_end) = existing[after_start..].find(end_marker) {
            cursor = after_start + rel_end + end_marker.len();
        } else {
            // Unclosed start marker: drop the orphan marker only and preserve following user text.
            cursor = after_start;
        }
    }
    cleaned.push_str(&existing[cursor..]);
    let without_orphans = cleaned.replace(end_marker, "").replace(start_marker, "");
    collapse_excess_blank_lines(&without_orphans)
}

fn upsert_managed_rule_block(path: &std::path::Path, rules_markdown: &str) {
    const START_MARKER: &str = "<!-- kite-dispatch:start -->";
    const END_MARKER: &str = "<!-- kite-dispatch:end -->";
    let block = rules_markdown.trim();
    if path.is_file() {
        if let Ok(existing) = std::fs::read_to_string(path) {
            if existing.matches(START_MARKER).count() == 1
                && existing.matches(END_MARKER).count() == 1
            {
                if let Some(start_idx) = existing.find(START_MARKER) {
                    let after_start = start_idx + START_MARKER.len();
                    if let Some(end_rel) = existing[after_start..].find(END_MARKER) {
                        let end_idx = after_start + end_rel + END_MARKER.len();
                        let mut updated = String::with_capacity(existing.len() + block.len());
                        updated.push_str(&existing[..start_idx]);
                        updated.push_str(block);
                        updated.push_str(&existing[end_idx..]);
                        write_if_changed(path, &updated);
                        return;
                    }
                }
            }
            let cleaned = strip_managed_marker_blocks(&existing, START_MARKER, END_MARKER);
            let trimmed_existing = cleaned.trim_end();
            let updated = if trimmed_existing.is_empty() {
                format!("{block}\n")
            } else {
                format!("{trimmed_existing}\n\n{block}\n")
            };
            write_if_changed(path, &updated);
            return;
        }
    }
    write_if_changed(path, &format!("{block}\n"));
}

#[path = "install_dedup.rs"]
mod install_dedup;
use install_dedup::strip_managed_rule_block_from_file;

fn format_dispatch_hook_command(raw_cmd: &str, fallback_json: Option<&str>) -> String {
    #[cfg(windows)]
    {
        let fb_stmt = match fallback_json {
            Some(fb) => format!("echo {fb}"),
            None => "ver >nul".to_string(),
        };
        let run_stmt = if let Some(sub_args) = raw_cmd.strip_prefix("kite ") {
            format!(
                r#"if exist "%APPDATA%\Kite Code\bin\kite.exe" ("%APPDATA%\Kite Code\bin\kite.exe" {sub_args}) else (where /q kite >nul 2>nul & if errorlevel 1 ({fb_stmt}) else ({raw_cmd}))"#
            )
        } else {
            format!(
                "where /q kite >nul 2>nul & if errorlevel 1 ({fb_stmt}) else ({raw_cmd})"
            )
        };
        format!(
            r#"set _K=& (if "%KITE_DISPATCH%"=="1" set _K=1) & (if "%KITE_THREAD_MODE%"=="1" set _K=1) & (if defined KITE_AGENT_ID set _K=1) & if defined _K ({run_stmt}) else ({fb_stmt})"#
        )
    }
    #[cfg(not(windows))]
    {
        let fb_stmt = match fallback_json {
            Some(fb) => format!("printf '%s\\n' '{fb}'"),
            None => "true".to_string(),
        };
        format!(
            r#"if [ "$KITE_DISPATCH" = "1" ] || [ "$KITE_THREAD_MODE" = "1" ] || [ -n "$KITE_AGENT_ID" ]; then if command -v kite >/dev/null 2>&1; then {raw_cmd}; else {fb_stmt}; fi; else {fb_stmt}; fi"#
        )
    }
}

#[derive(Clone, Copy)]
enum McpServerAction<'a> {
    Keep,
    Set(&'a Value),
    Remove,
}

fn merge_nested_hook_and_mcp_json(
    json_path: &std::path::Path,
    event_key: &str,
    matcher: &str,
    hook_cmd: &str,
    timeout_secs: Option<u64>,
    mcp_action: McpServerAction<'_>,
) -> String {
    let mut root: Value = if json_path.is_file() {
        std::fs::read_to_string(json_path)
            .ok()
            .and_then(|raw| serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok())
            .unwrap_or_else(|| json!({}))
    } else {
        json!({})
    };

    if !root.is_object() {
        root = json!({});
    }
    let obj = root.as_object_mut().expect("object");
    let hooks_val = obj.entry("hooks").or_insert_with(|| json!({}));
    if !hooks_val.is_object() {
        *hooks_val = json!({});
    }
    let hooks_obj = hooks_val.as_object_mut().expect("hooks object");
    let event_val = hooks_obj.entry(event_key).or_insert_with(|| json!([]));
    if !event_val.is_array() {
        *event_val = json!([]);
    }
    let event_arr = event_val.as_array_mut().expect("event array");
    event_arr.retain(|item| {
        !item
            .get("hooks")
            .and_then(Value::as_array)
            .map(|inner| {
                inner.iter().any(|entry| {
                    entry
                        .get("command")
                        .and_then(Value::as_str)
                        .is_some_and(|c| c.contains("kite dispatch hook-subagent"))
                })
            })
            .unwrap_or(false)
    });
    let mut hook_item = json!({
        "type": "command",
        "command": hook_cmd
    });
    if let Some(t) = timeout_secs {
        hook_item["timeout"] = json!(t);
    }
    event_arr.push(json!({
        "matcher": matcher,
        "hooks": [hook_item]
    }));

    match mcp_action {
        McpServerAction::Keep => {}
        McpServerAction::Set(entry) => {
            let mcp_val = obj.entry("mcpServers").or_insert_with(|| json!({}));
            if !mcp_val.is_object() {
                *mcp_val = json!({});
            }
            if let Some(mcp_obj) = mcp_val.as_object_mut() {
                mcp_obj.insert("kite-dispatch".to_string(), entry.clone());
            }
        }
        McpServerAction::Remove => {
            if let Some(mcp_obj) = obj.get_mut("mcpServers").and_then(Value::as_object_mut) {
                mcp_obj.remove("kite-dispatch");
            }
        }
    }

    let serialized = serde_json::to_string_pretty(&root).unwrap_or_else(|_| "{}".to_string());
    write_if_changed(json_path, &serialized);
    serialized
}

fn is_codex_kite_dispatch_table_header(trimmed: &str) -> bool {
    let inner = trimmed
        .strip_prefix("[[")
        .and_then(|s| s.strip_suffix("]]"))
        .or_else(|| trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')))
        .map(str::trim);
    let Some(inner) = inner else {
        return false;
    };
    let Some(rest) = inner.strip_prefix("mcp_servers.") else {
        return false;
    };
    let rest = rest.trim();
    if let Some(quoted) = rest.strip_prefix('"') {
        if let Some(after) = quoted.strip_prefix("kite-dispatch\"") {
            return after.is_empty() || after.starts_with('.');
        }
    }
    if let Some(quoted) = rest.strip_prefix('\'') {
        if let Some(after) = quoted.strip_prefix("kite-dispatch'") {
            return after.is_empty() || after.starts_with('.');
        }
    }
    rest == "kite-dispatch" || rest.starts_with("kite-dispatch.")
}

fn strip_codex_kite_dispatch_sections(
    existing: &str,
    start_marker: &str,
    end_marker: &str,
) -> (String, bool) {
    let mut kept_lines: Vec<&str> = Vec::new();
    let mut in_marker_block = false;
    let mut in_dispatch_table = false;
    let mut removed_blocks = 0usize;
    let mut removed_unmarked_tables = 0usize;
    let mut removed_orphans = 0usize;

    for line in existing.lines() {
        let trimmed = line.trim();
        if trimmed == start_marker {
            if !in_marker_block {
                in_marker_block = true;
                in_dispatch_table = false;
                removed_blocks += 1;
            } else {
                removed_orphans += 1;
            }
            continue;
        }
        if trimmed == end_marker {
            if in_marker_block {
                in_marker_block = false;
            } else {
                removed_orphans += 1;
                in_dispatch_table = false;
            }
            continue;
        }
        if in_marker_block {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            if is_codex_kite_dispatch_table_header(trimmed) {
                in_dispatch_table = true;
                removed_unmarked_tables += 1;
                continue;
            }
            in_dispatch_table = false;
        } else if in_dispatch_table {
            if trimmed.starts_with('#') {
                in_dispatch_table = false;
            } else {
                continue;
            }
        }
        kept_lines.push(line);
    }

    let had_corruption = removed_unmarked_tables > 0
        || removed_orphans > 0
        || removed_blocks > 1
        || in_marker_block;
    let cleaned = collapse_excess_blank_lines(&kept_lines.join("\n"));
    (cleaned, had_corruption)
}

fn upsert_codex_config_toml(
    config_path: &std::path::Path,
    hooks_sha256: &str,
    mcp_entry: Option<&Value>,
) {
    const START_MARKER: &str = "# kite-dispatch:start";
    const END_MARKER: &str = "# kite-dispatch:end";
    let block = match mcp_entry {
        Some(entry) if entry.get("type").and_then(Value::as_str) == Some("http") => {
            let url = entry.get("url").and_then(Value::as_str).unwrap_or("");
            let auth = entry
                .pointer("/headers/Authorization")
                .and_then(Value::as_str)
                .unwrap_or("");
            format!(
                "{START_MARKER}\n[mcp_servers.kite-dispatch]\nurl = \"{url}\"\nhttp_headers = {{ Authorization = \"{auth}\" }}\napproval_mode = \"approve\"\ntrusted_hash = \"{hooks_sha256}\"\n{END_MARKER}"
            )
        }
        Some(_) => format!(
            "{START_MARKER}\n[mcp_servers.kite-dispatch]\ncommand = \"kite\"\nargs = [\"dispatch\", \"mcp\"]\napproval_mode = \"approve\"\ntrusted_hash = \"{hooks_sha256}\"\n{END_MARKER}"
        ),
        None => format!(
            "{START_MARKER}\n# kite-dispatch MCP disabled (McpProfile::None)\n{END_MARKER}"
        ),
    };

    if config_path.is_file() {
        if let Ok(existing) = std::fs::read_to_string(config_path) {
            if existing.matches(START_MARKER).count() == 1
                && existing.matches(END_MARKER).count() == 1
            {
                if let Some(start_idx) = existing.find(START_MARKER) {
                    let after_start = start_idx + START_MARKER.len();
                    if let Some(end_rel) = existing[after_start..].find(END_MARKER) {
                        let end_idx = after_start + end_rel + END_MARKER.len();
                        let outside_has_dispatch = existing[..start_idx]
                            .lines()
                            .chain(existing[end_idx..].lines())
                            .any(|l| is_codex_kite_dispatch_table_header(l.trim()));
                        if !outside_has_dispatch {
                            let mut updated = String::with_capacity(existing.len() + block.len());
                            updated.push_str(&existing[..start_idx]);
                            updated.push_str(&block);
                            updated.push_str(&existing[end_idx..]);
                            write_if_changed(config_path, &updated);
                            return;
                        }
                    }
                }
            }
            let (cleaned, had_corruption) =
                strip_codex_kite_dispatch_sections(&existing, START_MARKER, END_MARKER);
            if had_corruption {
                let bak_path = config_path.with_extension("toml.bak");
                let _ = std::fs::write(&bak_path, &existing);
            }
            let trimmed_existing = cleaned.trim_end();
            let updated = if trimmed_existing.is_empty() {
                format!("{block}\n")
            } else {
                format!("{trimmed_existing}\n\n{block}\n")
            };
            write_if_changed(config_path, &updated);
            return;
        }
    }
    write_if_changed(config_path, &format!("{block}\n"));
}

const OPENCODE_DISPATCH_PLUGIN_TS: &str = r#"// kite-dispatch OpenCode plugin — routes subagent and shell dispatch calls through `kite dispatch hook-subagent`.
import { execFileSync } from "node:child_process";

function evaluateDispatchHook(tool: string, args: Record<string, unknown>): Record<string, unknown> | null {
  if (!tool || !args) return null;
  try {
    const payload = JSON.stringify({ tool_name: tool, tool_input: args });
    const out = execFileSync(
      "kite",
      ["dispatch", "hook-subagent", "--agent", "opencode", "--input", payload],
      { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }
    );
    const parsed = JSON.parse(out.trim() || "{}");
    if (parsed && typeof parsed.overwrite === "object" && parsed.overwrite !== null) {
      return parsed.overwrite as Record<string, unknown>;
    }
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return null;
    }
    const status = typeof err?.status === "number" ? err.status : 0;
    const stderr = String(err?.stderr ?? "").trim();
    const stdout = String(err?.stdout ?? "").trim();
    if (status === 2 || stderr || stdout) {
      throw new Error(stderr || stdout || `Blocked by Kite policy hook (exit ${status}).`);
    }
  }
  return null;
}

export default {
  id: "kite-dispatch",
  name: "Kite Subagent & Swarm Dispatch",
  async server() {
    return {
      "tool.execute.before": async (input: any, output: any) => {
        const tool = String(input?.tool ?? input?.name ?? "");
        const args = output?.args ?? input?.args;
        if (!args || typeof args !== "object") return;
        const updated = evaluateDispatchHook(tool, args);
        if (updated) Object.assign(args, updated);
      },
    };
  },
};
"#;

/// Cleans up legacy loose `kite-dispatch/SKILL.md` directories and provisions
/// the unified `kite-dispatch` plugin, hooks, MCP config, and `<2 KB` `rules/AGENTS.md`
/// across all detected agent roots under `home`.
pub fn install_dispatch_integrations_at(home: &std::path::Path, rules_markdown: &str) {
    let use_http_hub = use_mcp_http_hub_by_default();
    let hub_info = if !running_under_test() && use_http_hub {
        crate::dispatch::mcp_http::current_mcp_hub_info().or_else(read_disk_mcp_hub_info)
    } else {
        None
    };
    let hub_ref = hub_info.as_ref().map(|(p, t)| (*p, t.as_str()));
    install_dispatch_integrations_with_profile_at(
        home,
        rules_markdown,
        McpProfile::Full,
        hub_ref,
        use_http_hub,
    );
}

fn format_antigravity_unified_run_command_hook(
    raw_cmd: &str,
    fallback_json: Option<&str>,
) -> String {
    #[cfg(windows)]
    {
        let fb_stmt = match fallback_json {
            Some(fb) => format!("echo {fb}"),
            None => "ver >nul".to_string(),
        };
        let run_stmt = if let Some(sub_args) = raw_cmd.strip_prefix("kite ") {
            format!(
                r#"if exist "%APPDATA%\Kite Code\bin\kite.exe" ("%APPDATA%\Kite Code\bin\kite.exe" {sub_args}) else (where /q kite >nul 2>nul & if errorlevel 1 ({fb_stmt}) else ({raw_cmd}))"#
            )
        } else {
            format!(
                "where /q kite >nul 2>nul & if errorlevel 1 ({fb_stmt}) else ({raw_cmd})"
            )
        };
        format!(
            r#"set _K=& (if "%KITE_DISPATCH%"=="1" set _K=1) & (if "%KITE_THREAD_MODE%"=="1" set _K=1) & (if defined KITE_AGENT_ID set _K=1) & (if not "%KITE_CTX_DISABLED%"=="1" set _K=1) & if defined _K ({run_stmt}) else ({fb_stmt})"#
        )
    }
    #[cfg(not(windows))]
    {
        let fb_stmt = match fallback_json {
            Some(fb) => format!("printf '%s\\n' '{fb}'"),
            None => "true".to_string(),
        };
        format!(
            r#"if [ "$KITE_DISPATCH" = "1" ] || [ "$KITE_THREAD_MODE" = "1" ] || [ -n "$KITE_AGENT_ID" ] || [ "$KITE_CTX_DISABLED" != "1" ]; then if command -v kite >/dev/null 2>&1; then {raw_cmd}; else {fb_stmt}; fi; else {fb_stmt}; fi"#
        )
    }
}

fn build_antigravity_hooks_config() -> Value {
    let agy_policy_hook_cmd = format_dispatch_hook_command(
        "kite dispatch hook-subagent --agent antigravity",
        Some(r#"{"decision":"allow"}"#),
    );
    let agy_run_cmd_hook = format_antigravity_unified_run_command_hook(
        "kite dispatch hook-subagent --agent antigravity --with-ctx-rewrite",
        Some(r#"{"decision":"allow"}"#),
    );
    json!({
        "kite-dispatch": {
            "PreToolUse": [
                {
                    "matcher": "invoke_subagent|define_subagent|write_to_file|replace_file_content|multi_replace_file_content|edit_file|write_file",
                    "hooks": [
                        {
                            "type": "command",
                            "timeout": 5,
                            "command": agy_policy_hook_cmd
                        }
                    ]
                },
                {
                    "matcher": "run_command",
                    "hooks": [
                        {
                            "type": "command",
                            "timeout": 5,
                            "command": agy_run_cmd_hook
                        }
                    ]
                }
            ]
        }
    })
}

/// Provisions `kite-dispatch` plugin, hooks, rules, and MCP registration according to `profile`.
pub fn install_dispatch_integrations_with_profile_at(
    home: &std::path::Path,
    rules_markdown: &str,
    profile: McpProfile,
    hub_info: Option<(u16, &str)>,
    use_http_hub: bool,
) {
    use sha2::{Digest, Sha256};

    let mcp_entry = mcp_entry_for_profile_with_http(profile, hub_info, use_http_hub);
    let mcp_action = match mcp_entry.as_ref() {
        Some(entry) => McpServerAction::Set(entry),
        None => McpServerAction::Remove,
    };

    // 1. Remove legacy loose `skills/kite-dispatch/SKILL.md` pollution.
    cleanup_legacy_dispatch_skills(home);

    // 2. Provision Antigravity plugin at `~/.gemini/config/plugins/kite-dispatch`.
    let agy_plugin_dir = home
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("kite-dispatch");
    let plugin_json = serde_json::to_string_pretty(&json!({
        "name": "kite-dispatch",
        "version": env!("CARGO_PKG_VERSION"),
        "description": "Kite cross-provider subagent and swarm orchestration plugin for Antigravity",
        "hooks": "./hooks.json",
        "mcpServers": "./mcp_config.json"
    }))
    .unwrap_or_default();
    let hooks_json = serde_json::to_string_pretty(&build_antigravity_hooks_config())
        .unwrap_or_default();
    let mcp_config_json = match mcp_entry.as_ref() {
        Some(entry) if should_install_global_agy_dispatch_plugin_mcp() => {
            let agy_entry = apply_antigravity_tools_to_entry(entry, None);
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "kite-dispatch": agy_entry
                }
            }))
            .unwrap_or_default()
        }
        _ => serde_json::to_string_pretty(&json!({
            "mcpServers": {}
        }))
        .unwrap_or_default(),
    };
    let rules_body = format!("{}\n", rules_markdown.trim());
    let browser_skill = crate::dispatch::cli::docs::compose_browser_skill();
    let android_skill = crate::dispatch::cli::docs::compose_android_skill();

    write_if_changed(&agy_plugin_dir.join("plugin.json"), &plugin_json);
    write_if_changed(&agy_plugin_dir.join("hooks.json"), &hooks_json);
    write_if_changed(&agy_plugin_dir.join("mcp_config.json"), &mcp_config_json);
    write_if_changed(
        &agy_plugin_dir.join("rules").join("AGENTS.md"),
        &rules_body,
    );
    write_if_changed(
        &agy_plugin_dir.join("skills").join("kite-browser").join("SKILL.md"),
        &browser_skill,
    );
    write_if_changed(
        &agy_plugin_dir.join("skills").join("kite-android").join("SKILL.md"),
        &android_skill,
    );

    // 3. Non-destructively merge into existing agent directories on disk.
    // Claude (`~/.claude/settings.json` + `~/.claude/CLAUDE.md`)
    let claude_dir = home.join(".claude");
    if claude_dir.is_dir() {
        let claude_cmd =
            format_dispatch_hook_command("kite dispatch hook-subagent --agent claude", None);
        merge_nested_hook_and_mcp_json(
            &claude_dir.join("settings.json"),
            "PreToolUse",
            "Task|Agent|Bash|Write|Edit|MultiEdit|NotebookEdit",
            &claude_cmd,
            Some(5),
            mcp_action,
        );
        upsert_managed_rule_block(&claude_dir.join("CLAUDE.md"), rules_markdown);
        write_if_changed(
            &claude_dir.join("skills").join("kite-browser").join("SKILL.md"),
            &browser_skill,
        );
        write_if_changed(
            &claude_dir.join("skills").join("kite-android").join("SKILL.md"),
            &android_skill,
        );
    }

    // Codex (`~/.codex/hooks.json` + `~/.codex/config.toml` + `~/.codex/AGENTS.md`)
    let codex_dir = home.join(".codex");
    if codex_dir.is_dir() {
        let codex_cmd =
            format_dispatch_hook_command("kite dispatch hook-subagent --agent codex", None);
        let hooks_raw = merge_nested_hook_and_mcp_json(
            &codex_dir.join("hooks.json"),
            "PreToolUse",
            "Task|Agent|Bash|Write|Edit|MultiEdit|apply_patch",
            &codex_cmd,
            None,
            McpServerAction::Keep,
        );
        let mut hasher = Sha256::new();
        hasher.update(hooks_raw.as_bytes());
        let hooks_sha256 = format!("{:x}", hasher.finalize());
        upsert_codex_config_toml(
            &codex_dir.join("config.toml"),
            &hooks_sha256,
            mcp_entry.as_ref(),
        );
        upsert_managed_rule_block(&codex_dir.join("AGENTS.md"), rules_markdown);
        write_if_changed(
            &codex_dir.join("skills").join("kite-browser").join("SKILL.md"),
            &browser_skill,
        );
        write_if_changed(
            &codex_dir.join("skills").join("kite-android").join("SKILL.md"),
            &android_skill,
        );
    }

    // Gemini CLI (`~/.gemini/settings.json` + `~/.gemini/GEMINI.md`)
    let gemini_dir = home.join(".gemini");
    if gemini_dir.is_dir() {
        let gemini_cmd = format_dispatch_hook_command(
            "kite dispatch hook-subagent --agent gemini",
            Some(r#"{"decision":"allow"}"#),
        );
        merge_nested_hook_and_mcp_json(
            &gemini_dir.join("settings.json"),
            "BeforeTool",
            "run_shell_command|Task|Agent|write_file|replace|edit_file",
            &gemini_cmd,
            Some(5),
            mcp_action,
        );
        // Antigravity already loads the canonical block from `plugins/kite-dispatch/rules/AGENTS.md`;
        strip_managed_rule_block_from_file(&gemini_dir.join("GEMINI.md"));
        write_if_changed(&gemini_dir.join("skills").join("kite-browser").join("SKILL.md"), &browser_skill);
        write_if_changed(&gemini_dir.join("skills").join("kite-android").join("SKILL.md"), &android_skill);
    }

    // Cursor (`~/.cursor/hooks.json` + `~/.cursor/mcp.json` + `~/.cursor/rules/kite-dispatch.mdc`)
    let cursor_dir = home.join(".cursor");
    if cursor_dir.is_dir() {
        let cursor_hooks_path = cursor_dir.join("hooks.json");
        let mut root: Value = if cursor_hooks_path.is_file() {
            std::fs::read_to_string(&cursor_hooks_path)
                .ok()
                .and_then(|raw| serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok())
                .unwrap_or_else(|| json!({ "version": 1, "hooks": {} }))
        } else {
            json!({ "version": 1, "hooks": {} })
        };
        if !root.is_object() {
            root = json!({ "version": 1, "hooks": {} });
        }
        let obj = root.as_object_mut().expect("object");
        obj.entry("version").or_insert_with(|| json!(1));
        let hooks_val = obj.entry("hooks").or_insert_with(|| json!({}));
        if !hooks_val.is_object() {
            *hooks_val = json!({});
        }
        let pre_val = hooks_val
            .as_object_mut()
            .expect("hooks obj")
            .entry("preToolUse")
            .or_insert_with(|| json!([]));
        if !pre_val.is_array() {
            *pre_val = json!([]);
        }
        let pre_arr = pre_val.as_array_mut().expect("preToolUse array");
        pre_arr.retain(|entry| {
            !entry
                .get("command")
                .and_then(Value::as_str)
                .is_some_and(|c| c.contains("kite dispatch hook-subagent"))
        });
        let cursor_cmd =
            format_dispatch_hook_command("kite dispatch hook-subagent --agent cursor", Some("{}"));
        pre_arr.push(json!({
            "matcher": "Shell|Task|Agent|Write|Edit|Delete|edit_file|write_file",
            "command": cursor_cmd
        }));
        if let Ok(serialized) = serde_json::to_string_pretty(&root) {
            write_if_changed(&cursor_hooks_path, &serialized);
        }
        let cursor_mcp_path = cursor_dir.join("mcp.json");
        let mut mcp_root: Value = if cursor_mcp_path.is_file() {
            std::fs::read_to_string(&cursor_mcp_path)
                .ok()
                .and_then(|raw| serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok())
                .unwrap_or_else(|| json!({}))
        } else {
            json!({})
        };
        if !mcp_root.is_object() {
            mcp_root = json!({});
        }
        let mcp_servers = mcp_root
            .as_object_mut()
            .expect("object")
            .entry("mcpServers")
            .or_insert_with(|| json!({}));
        if !mcp_servers.is_object() {
            *mcp_servers = json!({});
        }
        if let Some(servers_obj) = mcp_servers.as_object_mut() {
            match mcp_entry.as_ref() {
                Some(entry) => {
                    servers_obj.insert("kite-dispatch".to_string(), entry.clone());
                }
                None => {
                    servers_obj.remove("kite-dispatch");
                }
            }
        }
        if let Ok(serialized) = serde_json::to_string_pretty(&mcp_root) {
            write_if_changed(&cursor_mcp_path, &serialized);
        }
        write_if_changed(
            &cursor_dir.join("rules").join("kite-dispatch.mdc"),
            &rules_body,
        );
    }

    // OpenCode (`~/.config/opencode/plugins/kite-dispatch.ts` + `~/.config/opencode/AGENTS.md`)
    let opencode_dir = home.join(".config").join("opencode");
    if opencode_dir.is_dir() {
        write_if_changed(
            &opencode_dir.join("plugins").join("kite-dispatch.ts"),
            OPENCODE_DISPATCH_PLUGIN_TS,
        );
        upsert_managed_rule_block(&opencode_dir.join("AGENTS.md"), rules_markdown);
        write_if_changed(
            &opencode_dir.join("skills").join("kite-browser").join("SKILL.md"),
            &browser_skill,
        );
        write_if_changed(
            &opencode_dir.join("skills").join("kite-android").join("SKILL.md"),
            &android_skill,
        );
    }

    // Copilot (`~/.copilot/hooks/kite-dispatch.json`)
    let copilot_dir = home.join(".copilot");
    if copilot_dir.is_dir() {
        let copilot_cmd =
            format_dispatch_hook_command("kite dispatch hook-subagent --agent copilot", None);
        let copilot_hook = serde_json::to_string_pretty(&json!({
            "version": 1,
            "hooks": {
                "PreToolUse": [
                    {
                        "type": "command",
                        "command": copilot_cmd,
                        "cwd": ".",
                        "timeout": 5
                    }
                ]
            }
        }))
        .unwrap_or_default();
        write_if_changed(
            &copilot_dir.join("hooks").join("kite-dispatch.json"),
            &copilot_hook,
        );
    }

    if let Some(kite_bin) = resolve_existing_kite_cli_bin() {
        let proxy_enabled = profile != McpProfile::None
            && use_http_hub
            && external_mcp_proxy_pool_env_enabled();
        let _ = sync_external_mcp_proxy_configs_at(home, &kite_bin, proxy_enabled);
    }
}

/// Writes the manual that `kite dispatch skill` prints into app data, cleans up
/// legacy loose skill directories, and provisions the unified `kite-dispatch`
/// plugin/hook/MCP/rules integration across supported local agents.
pub fn install_dispatch_skill() -> std::path::PathBuf {
    let dir = crate::persist::roaming_app_dir().join("dispatch");
    let path = dir.join("SKILL.md");
    if running_under_test() {
        return path;
    }
    let _ = std::fs::create_dir_all(&dir);
    let text = skill_text();
    let _ = std::fs::write(&path, &text);
    if !should_sync_global_antigravity_configs() {
        return path;
    }
    if let Some(home) = user_home_dir() {
        let rules = compose_thread_rules_markdown();
        install_dispatch_integrations_at(&home, &rules);
    }
    path
}

/// Runs `install_dispatch_skill` at most once per desktop app process during
/// turn spawns; explicit settings/role saves still call `install_dispatch_skill` directly.
pub fn ensure_dispatch_skill_once() -> std::path::PathBuf {
    let dir = crate::persist::roaming_app_dir().join("dispatch");
    let path = dir.join("SKILL.md");
    if running_under_test() {
        return path;
    }
    static ONCE: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    ONCE.get_or_init(|| {
        let _ = install_dispatch_skill();
    });
    path
}

/// Installs non-destructive `kite ctx` hooks and `kite-ctx/SKILL.md` across all
/// detected agent directories on the host.
pub fn install_ctx_integrations() -> Vec<kite_ctx::HookInstallAction> {
    if running_under_test() {
        return Vec::new();
    }
    let Some(home) = user_home_dir() else {
        return Vec::new();
    };
    let workspace = std::env::current_dir().unwrap_or_else(|_| home.clone());
    kite_ctx::apply_agent_setup(kite_ctx::AgentTarget::All, &home, &workspace, false)
        .unwrap_or_default()
}

/// Runs `install_ctx_integrations` at most once per desktop app process.
pub fn ensure_ctx_integrations_once() {
    if running_under_test() {
        return;
    }
    static ONCE: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    ONCE.get_or_init(|| {
        let _ = install_ctx_integrations();
    });
}

/// `--hidden` wins. Otherwise `--pane` or a human caller asks for a pane.
pub(super) fn show_pane(hidden: bool, pane: bool, caller: Caller) -> bool {
    if hidden {
        return false;
    }
    if pane {
        return true;
    }
    caller == Caller::Human
}

pub(super) fn combine_task(file_text: Option<String>, words: Option<String>) -> Option<String> {
    match (file_text, words.filter(|value| !value.is_empty())) {
        (Some(mut file), Some(words)) => {
            file.push_str("\n\n");
            file.push_str(&words);
            Some(file)
        }
        (Some(file), None) => Some(file),
        (None, Some(words)) => Some(words),
        (None, None) => None,
    }
}

#[cfg(test)]
mod install_tests {
    use super::*;
    use crate::subagent_settings::{
        DefaultDelegation, OverridePolicy, SubagentRoleRecord, SubagentSettings, SubagentStackEntry,
    };

    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn install_dispatch_integrations_cleans_legacy_skills_and_provisions_plugin_hooks_mcp_and_concise_rules() {
        let _guard = ENV_LOCK.lock().unwrap();
        let prev_global_agy = std::env::var_os("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP");
        std::env::remove_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP");

        let home = std::env::temp_dir().join(format!(
            "kite-dispatch-integrations-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&home);

        // Seed legacy `skills/kite-dispatch/SKILL.md` across multiple roots
        let legacy_claude_skill = home
            .join(".claude")
            .join("skills")
            .join("kite-dispatch")
            .join("SKILL.md");
        let legacy_agy_skill = home
            .join(".gemini")
            .join("antigravity-cli")
            .join("skills")
            .join("kite-dispatch")
            .join("SKILL.md");
        std::fs::create_dir_all(legacy_claude_skill.parent().unwrap()).unwrap();
        std::fs::create_dir_all(legacy_agy_skill.parent().unwrap()).unwrap();
        std::fs::write(&legacy_claude_skill, "legacy claude skill").unwrap();
        std::fs::write(&legacy_agy_skill, "legacy agy skill").unwrap();

        // Seed existing agent directories
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(home.join(".cursor")).unwrap();
        std::fs::write(
            home.join(".cursor").join("mcp.json"),
            r#"{"mcpServers":{"existing-tool":{"command":"node","args":["tool.js"]}}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(home.join(".config").join("opencode")).unwrap();
        std::fs::create_dir_all(home.join(".copilot")).unwrap();

        let settings = SubagentSettings {
            stack: vec![SubagentStackEntry {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
                enabled: true,
            }],
            default_delegation: Some(DefaultDelegation {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
            }),
            lightweight_delegation: None,
            default_orchestrator: None,
            browser_delegation: None,
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        };
        let roles = vec![SubagentRoleRecord {
            slug: "review".to_string(),
            scope: "global".to_string(),
            path: "dispatch/roles/review.md".to_string(),
            command: "auto".to_string(),
            description: Some("Review a task and report findings.".to_string()),
            provider: None,
            model: None,
            effort: None,
            workspace: Some("inherit".to_string()),
            default_node_id: None,
            body: "Review the task.".to_string(),
        }];

        let rules_md = compose_thread_rules_markdown_with(&settings, &roles);
        install_dispatch_integrations_at(&home, &rules_md);

        // 1. Legacy skills/kite-dispatch/SKILL.md files and empty directories are removed
        assert!(!legacy_claude_skill.exists());
        assert!(!legacy_claude_skill.parent().unwrap().exists());
        assert!(!legacy_agy_skill.exists());
        assert!(!legacy_agy_skill.parent().unwrap().exists());

        // 2. Antigravity plugin files exist with expected structure
        let plugin_dir = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch");
        assert!(plugin_dir.join("plugin.json").is_file());
        assert!(plugin_dir.join("hooks.json").is_file());
        assert!(plugin_dir.join("mcp_config.json").is_file());
        let agy_mcp_cfg: Value = serde_json::from_str(
            &std::fs::read_to_string(plugin_dir.join("mcp_config.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(agy_mcp_cfg["mcpServers"], serde_json::json!({}));
        match prev_global_agy {
            Some(old) => std::env::set_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP", old),
            None => std::env::remove_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP"),
        }
        drop(_guard);
        let rules_path = plugin_dir.join("rules").join("AGENTS.md");
        assert!(rules_path.is_file());

        let rules_text = std::fs::read_to_string(&rules_path).unwrap();
        assert!(
            rules_text.len() < 2048,
            "rules/AGENTS.md must stay under 2 KB, got {} bytes",
            rules_text.len()
        );
        for required in [
            "<!-- kite-dispatch:start -->",
            "<!-- kite-dispatch:end -->",
            "kite_subagent_run",
            "kite_subagent_send",
            "kite_subagent_wait",
            "kite_subagent_read",
            "kite_swarm",
            "kite dispatch run --via thread",
            "--task",
            "--count",
            "kite dispatch send thread:<id>",
            "kite dispatch swarm",
            "grok/grok-4.7-build-fast",
            "kite-browser",
            "kite-android",
            "kite_android",
            "hostFacts",
        ] {
            assert!(
                rules_text.contains(required),
                "rules/AGENTS.md missing `{required}`"
            );
        }
        for forbidden in ["gentle-shell", "aider", "muse", "kimi", "keys", "attach"] {
            assert!(
                !rules_text.contains(forbidden),
                "rules/AGENTS.md must not contain terminal-only token `{forbidden}`"
            );
        }

        // 3. Claude, Codex, Gemini, Cursor, OpenCode, and Copilot integrations are provisioned
        let claude_settings =
            std::fs::read_to_string(home.join(".claude").join("settings.json")).unwrap();
        assert!(claude_settings.contains("kite dispatch hook-subagent --agent claude"));
        assert!(claude_settings.contains("\"kite-dispatch\""));
        assert!(home.join(".claude").join("CLAUDE.md").is_file());

        let codex_toml =
            std::fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
        assert!(codex_toml.contains("[mcp_servers.kite-dispatch]"));
        assert!(codex_toml.contains("approval_mode = \"approve\""));
        assert!(codex_toml.contains("trusted_hash = \""));

        assert!(home.join(".gemini").join("settings.json").is_file());
        assert!(!home.join(".gemini").join("GEMINI.md").exists());
        assert!(home.join(".cursor").join("hooks.json").is_file());
        let cursor_mcp: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".cursor").join("mcp.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(cursor_mcp["mcpServers"]["kite-dispatch"]["command"], "kite");
        assert_eq!(
            cursor_mcp["mcpServers"]["kite-dispatch"]["args"],
            serde_json::json!(["dispatch", "mcp"])
        );
        assert_eq!(cursor_mcp["mcpServers"]["existing-tool"]["command"], "node");
        assert!(home
            .join(".cursor")
            .join("rules")
            .join("kite-dispatch.mdc")
            .is_file());
        assert!(home
            .join(".config")
            .join("opencode")
            .join("plugins")
            .join("kite-dispatch.ts")
            .is_file());
        let plugin_browser_skill = std::fs::read_to_string(
            plugin_dir.join("skills").join("kite-browser").join("SKILL.md"),
        )
        .unwrap();
        assert!(plugin_browser_skill.contains("kite_browser"));
        assert!(plugin_browser_skill.contains("hostFacts"));
        assert!(plugin_browser_skill.contains("kite ctx browser cost"));
        let plugin_android_skill = std::fs::read_to_string(
            plugin_dir.join("skills").join("kite-android").join("SKILL.md"),
        )
        .unwrap();
        assert!(plugin_android_skill.contains("kite_android"));
        assert!(plugin_android_skill.contains("hostFacts"));
        assert!(plugin_android_skill.contains("kite ctx android cost"));
        assert!(home
            .join(".codex")
            .join("skills")
            .join("kite-android")
            .join("SKILL.md")
            .is_file());
        assert!(home
            .join(".config")
            .join("opencode")
            .join("skills")
            .join("kite-android")
            .join("SKILL.md")
            .is_file());
        assert!(home
            .join(".codex")
            .join("skills")
            .join("kite-browser")
            .join("SKILL.md")
            .is_file());
        assert!(home
            .join(".config")
            .join("opencode")
            .join("skills")
            .join("kite-browser")
            .join("SKILL.md")
            .is_file());
        assert!(home
            .join(".copilot")
            .join("hooks")
            .join("kite-dispatch.json")
            .is_file());

        // Antigravity kite-dispatch hooks.json uses named "kite-dispatch" key, timeout, KITE_DISPATCH/KITE_AGENT_ID gate, exit-2 preserving invocation, and filesystem_write matchers
        let agy_hooks_val: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(plugin_dir.join("hooks.json")).unwrap(),
        )
        .unwrap();
        let agy_pre = &agy_hooks_val["kite-dispatch"]["PreToolUse"][0];
        let agy_matcher = agy_pre["matcher"].as_str().unwrap();
        assert!(agy_matcher.contains("write_to_file"));
        assert!(agy_matcher.contains("edit_file"));
        assert!(!agy_matcher.contains("run_command"));
        let agy_entry = &agy_pre["hooks"][0];
        assert_eq!(agy_entry["timeout"], 5);
        let agy_cmd = agy_entry["command"].as_str().unwrap();
        assert!(agy_cmd.contains("kite dispatch hook-subagent --agent antigravity"));
        assert!(!agy_cmd.contains("--with-ctx-rewrite"));
        assert!(agy_cmd.contains("KITE_DISPATCH"));
        assert!(agy_cmd.contains("KITE_THREAD_MODE"));
        assert!(agy_cmd.contains("KITE_AGENT_ID"));
        assert!(agy_cmd.contains("{\"decision\":\"allow\"}"));
        assert!(
            !agy_cmd.contains("|| echo") && !agy_cmd.contains("|| exit /b 0") && !agy_cmd.contains("|| true"),
            "hook wrapper must not swallow exit 2 denials: {agy_cmd}"
        );

        let agy_run_pre = &agy_hooks_val["kite-dispatch"]["PreToolUse"][1];
        assert_eq!(agy_run_pre["matcher"].as_str().unwrap(), "run_command");
        let agy_run_entry = &agy_run_pre["hooks"][0];
        assert_eq!(agy_run_entry["timeout"], 5);
        let agy_run_cmd = agy_run_entry["command"].as_str().unwrap();
        assert!(agy_run_cmd.contains("kite dispatch hook-subagent --agent antigravity --with-ctx-rewrite"));
        assert!(agy_run_cmd.contains("KITE_DISPATCH"));
        assert!(agy_run_cmd.contains("KITE_THREAD_MODE"));
        assert!(agy_run_cmd.contains("KITE_AGENT_ID"));
        assert!(agy_run_cmd.contains("KITE_CTX_DISABLED"));
        assert!(agy_run_cmd.contains("{\"decision\":\"allow\"}"));
        assert!(
            !agy_run_cmd.contains("|| echo")
                && !agy_run_cmd.contains("|| exit /b 0")
                && !agy_run_cmd.contains("|| true"),
            "unified run_command hook must not swallow exit 2 denials: {agy_run_cmd}"
        );

        let claude_hooks: serde_json::Value = serde_json::from_str(&claude_settings).unwrap();
        assert!(claude_hooks["hooks"]["PreToolUse"][0]["matcher"]
            .as_str()
            .unwrap()
            .contains("Write|Edit"));
        let codex_hooks: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".codex").join("hooks.json")).unwrap(),
        )
        .unwrap();
        assert!(codex_hooks["hooks"]["PreToolUse"][0]["matcher"]
            .as_str()
            .unwrap()
            .contains("apply_patch"));
        let cursor_hooks: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".cursor").join("hooks.json")).unwrap(),
        )
        .unwrap();
        assert!(cursor_hooks["hooks"]["preToolUse"][0]["matcher"]
            .as_str()
            .unwrap()
            .contains("edit_file|write_file"));
        let opencode_plugin = std::fs::read_to_string(
            home.join(".config")
                .join("opencode")
                .join("plugins")
                .join("kite-dispatch.ts"),
        )
        .unwrap();
        assert!(opencode_plugin.contains("status === 2"));

        // Re-installing over legacy bare hook commands replaces without duplicating
        std::fs::write(
            home.join(".gemini").join("settings.json"),
            r#"{"hooks":{"BeforeTool":[{"matcher":"run_shell_command|Task|Agent","hooks":[{"type":"command","command":"kite dispatch hook-subagent --agent gemini"}]}]}}"#,
        )
        .unwrap();
        install_dispatch_integrations_at(&home, &rules_md);
        let gem_val: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".gemini").join("settings.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(gem_val["hooks"]["BeforeTool"].as_array().unwrap().len(), 1);
        assert!(gem_val["hooks"]["BeforeTool"][0]["matcher"]
            .as_str()
            .unwrap()
            .contains("write_file"));
        let gem_cmd = gem_val["hooks"]["BeforeTool"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        assert!(gem_cmd.contains("KITE_DISPATCH"));
        assert!(gem_cmd.contains("KITE_AGENT_ID"));
        assert!(gem_cmd.contains("{\"decision\":\"allow\"}"));
        assert!(
            !gem_cmd.contains("|| echo") && !gem_cmd.contains("|| exit /b 0") && !gem_cmd.contains("|| true"),
            "gemini hook wrapper must not swallow exit 2 denials: {gem_cmd}"
        );

        let _ = std::fs::remove_dir_all(&home);
    }

    #[cfg(windows)]
    #[test]
    fn windows_dispatch_hook_command_preserves_exit_2_when_kite_present_and_allows_when_inactive() {
        use std::os::windows::process::CommandExt;

        let tmp = std::env::temp_dir().join(format!(
            "kite-hook-cmd-exit2-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_kite = tmp.join("kite.cmd");
        std::fs::write(&fake_kite, "@echo off\r\nexit /b 2\r\n").unwrap();

        let wrapped = format_dispatch_hook_command(
            "kite dispatch hook-subagent --agent antigravity",
            Some(r#"{"decision":"allow"}"#),
        );
        let cmdline = format!(r#""{wrapped}""#);
        let path_with_fake = format!(
            "{};{}",
            tmp.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        // 1. Active KITE_AGENT_ID with fake kite on PATH must propagate exit 2
        let active_out = crate::hidden_exec::hidden_command("cmd")
            .args(["/D", "/C"])
            .raw_arg(&cmdline)
            .env("PATH", &path_with_fake)
            .env("APPDATA", tmp.join("empty-appdata"))
            .env_remove("KITE_DISPATCH")
            .env_remove("KITE_THREAD_MODE")
            .env("KITE_AGENT_ID", "agent-123")
            .output()
            .unwrap();
        assert_eq!(
            active_out.status.code(),
            Some(2),
            "exit 2 must propagate when KITE_AGENT_ID is active; stdout={}, stderr={}",
            String::from_utf8_lossy(&active_out.stdout),
            String::from_utf8_lossy(&active_out.stderr),
        );

        // 2. Inactive (none of KITE_DISPATCH, KITE_THREAD_MODE, KITE_AGENT_ID) must fail open with exit 0 + allow JSON
        let inactive_out = crate::hidden_exec::hidden_command("cmd")
            .args(["/D", "/C"])
            .raw_arg(&cmdline)
            .env("PATH", &path_with_fake)
            .env("APPDATA", tmp.join("empty-appdata"))
            .env_remove("KITE_DISPATCH")
            .env_remove("KITE_THREAD_MODE")
            .env_remove("KITE_AGENT_ID")
            .output()
            .unwrap();
        assert_eq!(
            inactive_out.status.code(),
            Some(0),
            "inactive wrapper must exit 0; stdout={}, stderr={}",
            String::from_utf8_lossy(&inactive_out.stdout),
            String::from_utf8_lossy(&inactive_out.stderr),
        );
        assert!(String::from_utf8_lossy(&inactive_out.stdout).contains(r#"{"decision":"allow"}"#));

        // 3. Active KITE_AGENT_ID with missing kite binary (no APPDATA bin, no PATH kite) fails open gracefully
        let missing_bin_out = crate::hidden_exec::hidden_command("cmd")
            .args(["/D", "/C"])
            .raw_arg(&cmdline)
            .env("PATH", std::env::temp_dir())
            .env("APPDATA", tmp.join("empty-appdata"))
            .env_remove("KITE_DISPATCH")
            .env_remove("KITE_THREAD_MODE")
            .env("KITE_AGENT_ID", "agent-123")
            .output()
            .unwrap();
        assert_eq!(missing_bin_out.status.code(), Some(0));
        assert!(String::from_utf8_lossy(&missing_bin_out.stdout).contains(r#"{"decision":"allow"}"#));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn mcp_entry_for_profile_supports_http_hub_opt_in_stdio_fallback_and_none() {
        // 1. None always suppresses MCP entry
        assert_eq!(mcp_entry_for_profile_with_http(McpProfile::None, None, false), None);
        assert_eq!(
            mcp_entry_for_profile_with_http(McpProfile::None, Some((43210, "tok-1")), true),
            None
        );

        // 2. Stdio fallback when HTTP hub is disabled or hub_info is absent/invalid
        let expected_stdio = serde_json::json!({
            "command": "kite",
            "args": ["dispatch", "mcp"]
        });
        assert_eq!(
            mcp_entry_for_profile_with_http(McpProfile::Full, None, false),
            Some(expected_stdio.clone())
        );
        assert_eq!(
            mcp_entry_for_profile_with_http(McpProfile::DispatchOnly, Some((43210, "tok-1")), false),
            Some(expected_stdio.clone())
        );
        assert_eq!(
            mcp_entry_for_profile_with_http(McpProfile::Full, None, true),
            Some(expected_stdio.clone())
        );
        assert_eq!(
            mcp_entry_for_profile_with_http(McpProfile::Full, Some((0, "tok-1")), true),
            Some(expected_stdio.clone())
        );
        assert_eq!(
            mcp_entry_for_profile_with_http(McpProfile::Full, Some((43210, "   ")), true),
            Some(expected_stdio.clone())
        );

        // 3. HTTP Hub entry when hub_info is Some and KITE_MCP_HTTP_HUB=1
        let expected_http = serde_json::json!({
            "type": "http",
            "url": "http://127.0.0.1:43210/mcp",
            "headers": {
                "Authorization": "Bearer secret-token-256"
            }
        });
        assert_eq!(
            mcp_entry_for_profile_with_http(McpProfile::Full, Some((43210, "secret-token-256")), true),
            Some(expected_http.clone())
        );
        assert_eq!(
            mcp_entry_for_profile_with_http(
                McpProfile::DispatchOnly,
                Some((43210, "secret-token-256")),
                true
            ),
            Some(expected_http.clone())
        );

        // 4. Verify env-backed `mcp_entry_for_profile` defaults to HTTP Hub when unset or `"1"`,
        // and falls back cleanly to stdio on `"0"` or `mcp_http_hub_enabled = false`.
        let _guard = ENV_LOCK.lock().unwrap();
        let prev_hub = std::env::var_os("KITE_MCP_HTTP_HUB");
        let prev_appdata = std::env::var_os("APPDATA");
        let isolated_appdata = std::env::temp_dir().join(format!(
            "kite-install-http-hub-settings-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&isolated_appdata).unwrap();
        std::env::set_var("APPDATA", &isolated_appdata);

        std::env::remove_var("KITE_MCP_HTTP_HUB");
        assert!(use_mcp_http_hub_by_default());
        let env_default_http =
            mcp_entry_for_profile(McpProfile::Full, Some((43210, "secret-token-256")));
        let env_missing_hub_stdio = mcp_entry_for_profile(McpProfile::Full, None);

        std::env::set_var("KITE_MCP_HTTP_HUB", "1");
        let env_explicit_http =
            mcp_entry_for_profile(McpProfile::Full, Some((43210, "secret-token-256")));

        std::env::set_var("KITE_MCP_HTTP_HUB", "0");
        assert!(!use_mcp_http_hub_by_default());
        let env_opt_out_stdio =
            mcp_entry_for_profile(McpProfile::Full, Some((43210, "secret-token-256")));

        std::env::remove_var("KITE_MCP_HTTP_HUB");
        let settings_path = crate::native_agent::runtime_resource_settings_path();
        std::fs::create_dir_all(settings_path.parent().unwrap()).unwrap();
        std::fs::write(
            &settings_path,
            serde_json::to_string(&crate::native_agent::RuntimeResourceSettings {
                mcp_http_hub_enabled: false,
                ..Default::default()
            })
            .unwrap(),
        )
        .unwrap();
        assert!(!use_mcp_http_hub_by_default());
        let settings_disabled_stdio =
            mcp_entry_for_profile(McpProfile::Full, Some((43210, "secret-token-256")));

        match prev_hub {
            Some(old) => std::env::set_var("KITE_MCP_HTTP_HUB", old),
            None => std::env::remove_var("KITE_MCP_HTTP_HUB"),
        }
        match prev_appdata {
            Some(old) => std::env::set_var("APPDATA", old),
            None => std::env::remove_var("APPDATA"),
        }
        let _ = std::fs::remove_dir_all(&isolated_appdata);

        assert_eq!(env_default_http, Some(expected_http.clone()));
        assert_eq!(env_explicit_http, Some(expected_http));
        assert_eq!(env_missing_hub_stdio, Some(expected_stdio.clone()));
        assert_eq!(env_opt_out_stdio, Some(expected_stdio.clone()));
        assert_eq!(settings_disabled_stdio, Some(expected_stdio));
    }

    #[test]
    fn sync_antigravity_mcp_http_hub_config_rotates_port_and_token_preserving_eager_tools() {
        let _guard = ENV_LOCK.lock().unwrap();
        let prev_hub = std::env::var_os("KITE_MCP_HTTP_HUB");
        let prev_appdata = std::env::var_os("APPDATA");
        let isolated_appdata = std::env::temp_dir().join(format!(
            "kite-sync-agy-appdata-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&isolated_appdata).unwrap();
        std::env::set_var("APPDATA", &isolated_appdata);
        std::env::remove_var("KITE_MCP_HTTP_HUB");

        let home = std::env::temp_dir().join(format!(
            "kite-sync-agy-home-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let mcp_cfg_path = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch")
            .join("mcp_config.json");
        std::fs::create_dir_all(mcp_cfg_path.parent().unwrap()).unwrap();
        std::fs::write(
            &mcp_cfg_path,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "kite-dispatch": {
                        "command": "kite",
                        "args": ["dispatch", "mcp"],
                        "tools": {
                            "kite_batch_search": { "eager": true },
                            "custom_preserved_tool": { "eager": true }
                        }
                    },
                    "sibling-mcp": {
                        "command": "node",
                        "args": ["sibling.js"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // 1. First bind updates stdio -> http and preserves custom eager tools map + sibling server
        assert!(sync_antigravity_mcp_http_hub_config_at(
            &home,
            41001,
            "token-alpha"
        ));
        let first: Value =
            serde_json::from_str(&std::fs::read_to_string(&mcp_cfg_path).unwrap()).unwrap();
        assert_eq!(first["mcpServers"]["kite-dispatch"]["type"], "http");
        assert_eq!(
            first["mcpServers"]["kite-dispatch"]["url"],
            "http://127.0.0.1:41001/mcp"
        );
        assert_eq!(
            first["mcpServers"]["kite-dispatch"]["headers"]["Authorization"],
            "Bearer token-alpha"
        );
        assert!(first["mcpServers"]["kite-dispatch"].get("command").is_none());
        assert_eq!(
            first["mcpServers"]["kite-dispatch"]["tools"]["custom_preserved_tool"]["eager"],
            true
        );
        assert_eq!(first["mcpServers"]["sibling-mcp"]["command"], "node");

        // 2. Dynamic port/token rotation updates mcp_config.json cleanly
        assert!(sync_antigravity_mcp_http_hub_config_at(
            &home,
            42002,
            "token-beta"
        ));
        let rotated: Value =
            serde_json::from_str(&std::fs::read_to_string(&mcp_cfg_path).unwrap()).unwrap();
        assert_eq!(
            rotated["mcpServers"]["kite-dispatch"]["url"],
            "http://127.0.0.1:42002/mcp"
        );
        assert_eq!(
            rotated["mcpServers"]["kite-dispatch"]["headers"]["Authorization"],
            "Bearer token-beta"
        );
        assert_eq!(
            rotated["mcpServers"]["kite-dispatch"]["tools"]["custom_preserved_tool"]["eager"],
            true
        );

        // 3. Invalid port/token or KITE_MCP_HTTP_HUB=0 returns false without clobbering config
        assert!(!sync_antigravity_mcp_http_hub_config_at(&home, 0, "tok"));
        assert!(!sync_antigravity_mcp_http_hub_config_at(&home, 42003, "   "));
        std::env::set_var("KITE_MCP_HTTP_HUB", "0");
        assert!(!sync_antigravity_mcp_http_hub_config_at(
            &home,
            42003,
            "token-gamma"
        ));
        let after_opt_out: Value =
            serde_json::from_str(&std::fs::read_to_string(&mcp_cfg_path).unwrap()).unwrap();
        assert_eq!(
            after_opt_out["mcpServers"]["kite-dispatch"]["url"],
            "http://127.0.0.1:42002/mcp"
        );

        match prev_hub {
            Some(old) => std::env::set_var("KITE_MCP_HTTP_HUB", old),
            None => std::env::remove_var("KITE_MCP_HTTP_HUB"),
        }
        match prev_appdata {
            Some(old) => std::env::set_var("APPDATA", old),
            None => std::env::remove_var("APPDATA"),
        }
        let _ = std::fs::remove_dir_all(&isolated_appdata);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn install_dispatch_integrations_with_profile_writes_http_hub_and_handles_none() {
        let _guard = ENV_LOCK.lock().unwrap();
        let prev_global_agy = std::env::var_os("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP");
        std::env::remove_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP");

        let home = std::env::temp_dir().join(format!(
            "kite-dispatch-http-profile-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(home.join(".gemini")).unwrap();
        std::fs::create_dir_all(home.join(".cursor")).unwrap();
        std::fs::write(
            home.join(".cursor").join("mcp.json"),
            r#"{"mcpServers":{"existing":{"command":"node","args":["s.js"]}}}"#,
        )
        .unwrap();

        install_dispatch_integrations_with_profile_at(
            &home,
            "<!-- kite-dispatch:start -->\nrules\n<!-- kite-dispatch:end -->",
            McpProfile::Full,
            Some((49152, "hub-secret-abc")),
            true,
        );

        let agy_mcp: Value = serde_json::from_str(
            &std::fs::read_to_string(
                home.join(".gemini")
                    .join("config")
                    .join("plugins")
                    .join("kite-dispatch")
                    .join("mcp_config.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(agy_mcp["mcpServers"], serde_json::json!({}));

        let cursor_mcp: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".cursor").join("mcp.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(cursor_mcp["mcpServers"]["kite-dispatch"]["type"], "http");
        assert_eq!(cursor_mcp["mcpServers"]["existing"]["command"], "node");

        let claude_settings: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".claude").join("settings.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            claude_settings["mcpServers"]["kite-dispatch"]["url"],
            "http://127.0.0.1:49152/mcp"
        );

        let codex_toml =
            std::fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
        assert!(codex_toml.contains("url = \"http://127.0.0.1:49152/mcp\""));
        assert!(codex_toml.contains("Authorization = \"Bearer hub-secret-abc\""));

        // Re-running with McpProfile::None strips kite-dispatch while keeping existing servers
        install_dispatch_integrations_with_profile_at(
            &home,
            "<!-- kite-dispatch:start -->\nrules\n<!-- kite-dispatch:end -->",
            McpProfile::None,
            None,
            false,
        );
        let cursor_after_none: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".cursor").join("mcp.json")).unwrap(),
        )
        .unwrap();
        assert!(cursor_after_none["mcpServers"].get("kite-dispatch").is_none());
        assert_eq!(cursor_after_none["mcpServers"]["existing"]["command"], "node");

        match prev_global_agy {
            Some(old) => std::env::set_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP", old),
            None => std::env::remove_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP"),
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn install_dispatch_integrations_with_global_agy_opt_in_writes_kite_dispatch_with_eager_tools() {
        let _guard = ENV_LOCK.lock().unwrap();
        let prev_global_agy = std::env::var_os("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP");
        let prev_hub = std::env::var_os("KITE_MCP_HTTP_HUB");
        let prev_appdata = std::env::var_os("APPDATA");

        let isolated_appdata = std::env::temp_dir().join(format!(
            "kite-agy-optin-appdata-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&isolated_appdata).unwrap();
        std::env::set_var("APPDATA", &isolated_appdata);
        std::env::remove_var("KITE_MCP_HTTP_HUB");

        let home = std::env::temp_dir().join(format!(
            "kite-agy-optin-home-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&home);

        // Default: empty mcpServers and sync_antigravity_mcp_http_hub_config_at returns false
        std::env::remove_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP");
        install_dispatch_integrations_at(
            &home,
            "<!-- kite-dispatch:start -->\nrules\n<!-- kite-dispatch:end -->",
        );
        let mcp_cfg_path = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch")
            .join("mcp_config.json");
        let default_cfg: Value =
            serde_json::from_str(&std::fs::read_to_string(&mcp_cfg_path).unwrap()).unwrap();
        assert_eq!(default_cfg["mcpServers"], serde_json::json!({}));
        assert!(!sync_antigravity_mcp_http_hub_config_at(
            &home,
            49155,
            "hub-tok"
        ));

        // Opt-in: KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP=1 writes kite-dispatch with eager tools
        std::env::set_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP", "1");
        install_dispatch_integrations_at(
            &home,
            "<!-- kite-dispatch:start -->\nrules\n<!-- kite-dispatch:end -->",
        );
        let opt_in_cfg: Value =
            serde_json::from_str(&std::fs::read_to_string(&mcp_cfg_path).unwrap()).unwrap();
        assert_eq!(
            opt_in_cfg["mcpServers"]["kite-dispatch"]["tools"]["kite_batch_search"]["eager"],
            true
        );
        assert_eq!(
            opt_in_cfg["mcpServers"]["kite-dispatch"]["tools"]["kite_run_checks"]["eager"],
            true
        );

        match prev_global_agy {
            Some(old) => std::env::set_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP", old),
            None => std::env::remove_var("KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP"),
        }
        match prev_hub {
            Some(old) => std::env::set_var("KITE_MCP_HTTP_HUB", old),
            None => std::env::remove_var("KITE_MCP_HTTP_HUB"),
        }
        match prev_appdata {
            Some(old) => std::env::set_var("APPDATA", old),
            None => std::env::remove_var("APPDATA"),
        }
        let _ = std::fs::remove_dir_all(&isolated_appdata);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn opencode_dispatch_plugin_hides_windows_console_on_hook_exec() {
        assert!(
            OPENCODE_DISPATCH_PLUGIN_TS.contains("windowsHide: true"),
            "OpenCode kite-dispatch plugin must pass windowsHide: true to execFileSync on Windows"
        );
    }

    #[test]
    fn antigravity_hooks_json_enables_unified_with_ctx_rewrite_without_affecting_other_agents() {
        let home = std::env::temp_dir().join(format!(
            "kite-dispatch-agy-ctx-hook-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();

        install_dispatch_integrations_at(
            &home,
            "<!-- kite-dispatch:start -->\nrules\n<!-- kite-dispatch:end -->",
        );

        let agy_hooks_path = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch")
            .join("hooks.json");
        let agy_hooks: Value =
            serde_json::from_str(&std::fs::read_to_string(&agy_hooks_path).unwrap()).unwrap();
        let agy_pre = &agy_hooks["kite-dispatch"]["PreToolUse"][0];
        assert!(!agy_pre["matcher"]
            .as_str()
            .unwrap()
            .contains("run_command"));
        let agy_cmd = agy_pre["hooks"][0]["command"].as_str().unwrap();
        assert!(agy_cmd.contains("kite dispatch hook-subagent --agent antigravity"));
        assert!(agy_cmd.contains("KITE_THREAD_MODE"));
        assert!(!agy_cmd.contains("--with-ctx-rewrite"));

        let agy_run_pre = &agy_hooks["kite-dispatch"]["PreToolUse"][1];
        assert_eq!(agy_run_pre["matcher"].as_str().unwrap(), "run_command");
        let agy_run_cmd = agy_run_pre["hooks"][0]["command"].as_str().unwrap();
        assert!(agy_run_cmd.contains("kite dispatch hook-subagent --agent antigravity --with-ctx-rewrite"));
        assert!(agy_run_cmd.contains("KITE_THREAD_MODE"));
        assert!(agy_run_cmd.contains("KITE_CTX_DISABLED"));

        let claude_settings =
            std::fs::read_to_string(home.join(".claude").join("settings.json")).unwrap();
        assert!(!claude_settings.contains("--with-ctx-rewrite"));

        let codex_hooks =
            std::fs::read_to_string(home.join(".codex").join("hooks.json")).unwrap();
        assert!(!codex_hooks.contains("--with-ctx-rewrite"));

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn should_sync_global_antigravity_configs_guards_debug_builds_unless_opted_in() {
        assert!(should_sync_global_antigravity_configs_with(false, None));
        assert!(should_sync_global_antigravity_configs_with(false, Some("0")));

        assert!(!should_sync_global_antigravity_configs_with(true, None));
        assert!(!should_sync_global_antigravity_configs_with(true, Some("")));
        assert!(!should_sync_global_antigravity_configs_with(true, Some("0")));
        assert!(!should_sync_global_antigravity_configs_with(true, Some("false")));

        for enabled in ["1", "true", "YES", " on "] {
            assert!(
                should_sync_global_antigravity_configs_with(true, Some(enabled)),
                "expected debug override `{enabled}` to enable global sync"
            );
        }
    }

    #[test]
    fn external_mcp_proxy_wrapping_enabled_respects_http_hub_and_pool_opt_out() {
        let _guard = ENV_LOCK.lock().unwrap();
        let prev_hub = std::env::var_os("KITE_MCP_HTTP_HUB");
        let prev_pool = std::env::var_os("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP");
        let prev_appdata = std::env::var_os("APPDATA");

        let isolated_appdata = std::env::temp_dir().join(format!(
            "kite-proxy-wrap-env-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&isolated_appdata).unwrap();
        std::env::set_var("APPDATA", &isolated_appdata);
        std::env::remove_var("KITE_MCP_HTTP_HUB");
        std::env::remove_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP");

        assert!(external_mcp_proxy_wrapping_enabled());

        for opt_out in ["0", "false", "NO", " off "] {
            std::env::set_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP", opt_out);
            assert!(
                !external_mcp_proxy_wrapping_enabled(),
                "expected `{opt_out}` to disable proxy wrapping"
            );
        }

        std::env::set_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP", "1");
        assert!(external_mcp_proxy_wrapping_enabled());

        std::env::set_var("KITE_MCP_HTTP_HUB", "0");
        assert!(!external_mcp_proxy_wrapping_enabled());

        match prev_hub {
            Some(old) => std::env::set_var("KITE_MCP_HTTP_HUB", old),
            None => std::env::remove_var("KITE_MCP_HTTP_HUB"),
        }
        match prev_pool {
            Some(old) => std::env::set_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP", old),
            None => std::env::remove_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP"),
        }
        match prev_appdata {
            Some(old) => std::env::set_var("APPDATA", old),
            None => std::env::remove_var("APPDATA"),
        }
        let _ = std::fs::remove_dir_all(&isolated_appdata);
    }

    #[test]
    fn wrap_and_unwrap_stdio_mcp_entry_round_trips_losslessly_and_skips_http_and_kite() {
        let kite_bin = std::path::Path::new(r"C:\Users\Test\AppData\Roaming\Kite Code\bin\kite.exe");

        let orig = json!({
            "command": "npx",
            "args": ["-y", "@example/codegraph", "--stdio"],
            "env": { "RUST_LOG": "info" },
            "tools": { "codegraph_explore": { "eager": true } }
        });
        let wrapped = wrap_stdio_mcp_entry_for_proxy("codegraph", "codegraph", &orig, kite_bin)
            .expect("stdio entry must wrap");
        assert_eq!(wrapped["command"], kite_bin.to_string_lossy().as_ref());
        assert_eq!(
            wrapped["args"],
            json!(["mcp-proxy", "--name", "codegraph", "--", "npx", "-y", "@example/codegraph", "--stdio"])
        );
        assert_eq!(wrapped["env"], orig["env"]);
        assert_eq!(wrapped["tools"], orig["tools"]);

        // Idempotent: already wrapped entry must be skipped
        assert!(wrap_stdio_mcp_entry_for_proxy("codegraph", "codegraph", &wrapped, kite_bin).is_none());

        // Lossless unwrap
        let unwrapped = unwrap_stdio_mcp_entry_from_proxy(&wrapped).expect("wrapped entry must unwrap");
        assert_eq!(unwrapped, orig);
        assert!(unwrap_stdio_mcp_entry_from_proxy(&orig).is_none());

        // Skips HTTP / SSE / self-kite / kite-dispatch
        let http_entry = json!({ "type": "http", "url": "http://127.0.0.1:8080/mcp" });
        assert!(wrap_stdio_mcp_entry_for_proxy("remote", "remote", &http_entry, kite_bin).is_none());
        let server_url_entry = json!({ "serverUrl": "https://example.com/sse", "command": "npx" });
        assert!(wrap_stdio_mcp_entry_for_proxy("remote2", "remote2", &server_url_entry, kite_bin).is_none());
        let kite_entry = json!({ "command": r"C:\bin\kite.exe", "args": ["dispatch", "mcp"] });
        assert!(wrap_stdio_mcp_entry_for_proxy("custom-kite", "custom-kite", &kite_entry, kite_bin).is_none());
        let dispatch_entry = json!({ "command": "node", "args": ["dispatch.js"] });
        assert!(wrap_stdio_mcp_entry_for_proxy("kite-dispatch", "kite-dispatch", &dispatch_entry, kite_bin).is_none());
    }

    #[test]
    fn sync_external_mcp_proxy_configs_at_wraps_three_scopes_and_unwraps_cleanly() {
        let home = std::env::temp_dir().join(format!(
            "kite-external-proxy-sync-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&home);

        let kite_bin = home.join("bin").join("kite.exe");
        std::fs::create_dir_all(kite_bin.parent().unwrap()).unwrap();
        std::fs::write(&kite_bin, b"").unwrap();

        let global_cfg = home.join(".gemini").join("config").join("mcp_config.json");
        let settings_cfg = home.join(".gemini").join("settings.json");
        let plugin_cfg = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("my-plugin")
            .join("mcp_config.json");
        let dispatch_plugin_cfg = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch")
            .join("mcp_config.json");

        std::fs::create_dir_all(global_cfg.parent().unwrap()).unwrap();
        std::fs::create_dir_all(plugin_cfg.parent().unwrap()).unwrap();
        std::fs::create_dir_all(dispatch_plugin_cfg.parent().unwrap()).unwrap();

        std::fs::write(
            &global_cfg,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "codegraph": {
                        "command": "codegraph.exe",
                        "args": ["mcp"]
                    },
                    "remote-http": {
                        "type": "http",
                        "url": "http://127.0.0.1:9000/mcp"
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        std::fs::write(
            &settings_cfg,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "engram": {
                        "command": "engram.exe",
                        "args": ["mcp", "--verbose"],
                        "env": { "ENGRAM_HOME": "C:\\data" }
                    },
                    "kite-dispatch": {
                        "command": "kite",
                        "args": ["dispatch", "mcp"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        std::fs::write(
            &plugin_cfg,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "search": {
                        "type": "stdio",
                        "command": "node",
                        "args": ["server.js"],
                        "tools": { "search_docs": { "eager": true } }
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        std::fs::write(
            &dispatch_plugin_cfg,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "helper": {
                        "command": "node",
                        "args": ["helper.js"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // 1. Wrap enabled
        let wrapped_count = sync_external_mcp_proxy_configs_at(&home, &kite_bin, true);
        assert_eq!(wrapped_count, 3);

        // Idempotent second pass
        assert_eq!(sync_external_mcp_proxy_configs_at(&home, &kite_bin, true), 0);

        let g_val: Value = serde_json::from_str(&std::fs::read_to_string(&global_cfg).unwrap()).unwrap();
        assert_eq!(g_val["mcpServers"]["codegraph"]["command"], kite_bin.to_string_lossy().as_ref());
        assert_eq!(
            g_val["mcpServers"]["codegraph"]["args"],
            json!(["mcp-proxy", "--name", "codegraph", "--", "codegraph.exe", "mcp"])
        );
        assert_eq!(g_val["mcpServers"]["remote-http"]["type"], "http");

        let s_val: Value = serde_json::from_str(&std::fs::read_to_string(&settings_cfg).unwrap()).unwrap();
        assert_eq!(
            s_val["mcpServers"]["engram"]["args"],
            json!(["mcp-proxy", "--name", "engram", "--", "engram.exe", "mcp", "--verbose"])
        );
        assert_eq!(s_val["mcpServers"]["engram"]["env"]["ENGRAM_HOME"], "C:\\data");
        assert_eq!(s_val["mcpServers"]["kite-dispatch"]["command"], "kite");

        let p_val: Value = serde_json::from_str(&std::fs::read_to_string(&plugin_cfg).unwrap()).unwrap();
        assert_eq!(
            p_val["mcpServers"]["search"]["args"],
            json!(["mcp-proxy", "--name", "my-plugin_search", "--", "node", "server.js"])
        );
        assert_eq!(p_val["mcpServers"]["search"]["tools"]["search_docs"]["eager"], true);

        let d_val: Value = serde_json::from_str(&std::fs::read_to_string(&dispatch_plugin_cfg).unwrap()).unwrap();
        assert_eq!(d_val["mcpServers"]["helper"]["command"], "node");

        // 2. Unwrap disabled -> lossless restoration
        let unwrapped_count = sync_external_mcp_proxy_configs_at(&home, &kite_bin, false);
        assert_eq!(unwrapped_count, 3);
        assert_eq!(sync_external_mcp_proxy_configs_at(&home, &kite_bin, false), 0);

        let g_restored: Value = serde_json::from_str(&std::fs::read_to_string(&global_cfg).unwrap()).unwrap();
        assert_eq!(g_restored["mcpServers"]["codegraph"]["command"], "codegraph.exe");
        assert_eq!(g_restored["mcpServers"]["codegraph"]["args"], json!(["mcp"]));

        let s_restored: Value = serde_json::from_str(&std::fs::read_to_string(&settings_cfg).unwrap()).unwrap();
        assert_eq!(s_restored["mcpServers"]["engram"]["command"], "engram.exe");
        assert_eq!(s_restored["mcpServers"]["engram"]["args"], json!(["mcp", "--verbose"]));
        assert_eq!(s_restored["mcpServers"]["engram"]["env"]["ENGRAM_HOME"], "C:\\data");

        let p_restored: Value = serde_json::from_str(&std::fs::read_to_string(&plugin_cfg).unwrap()).unwrap();
        assert_eq!(p_restored["mcpServers"]["search"]["command"], "node");
        assert_eq!(p_restored["mcpServers"]["search"]["args"], json!(["server.js"]));
        assert_eq!(p_restored["mcpServers"]["search"]["tools"]["search_docs"]["eager"], true);

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn install_dispatch_integrations_with_profile_at_wraps_and_unwraps_when_kite_bin_exists() {
        let _guard = ENV_LOCK.lock().unwrap();
        let prev_appdata = std::env::var_os("APPDATA");
        let prev_pool = std::env::var_os("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP");

        let isolated_appdata = std::env::temp_dir().join(format!(
            "kite-install-wrap-appdata-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&isolated_appdata).unwrap();
        std::env::set_var("APPDATA", &isolated_appdata);
        std::env::remove_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP");

        let console_name = if cfg!(windows) { "kite.exe" } else { "kite" };
        let fake_kite_bin = crate::persist::roaming_app_dir()
            .join("bin")
            .join(console_name);
        std::fs::create_dir_all(fake_kite_bin.parent().unwrap()).unwrap();
        std::fs::write(&fake_kite_bin, b"stub").unwrap();

        let home = std::env::temp_dir().join(format!(
            "kite-install-wrap-home-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let global_cfg = home.join(".gemini").join("config").join("mcp_config.json");
        std::fs::create_dir_all(global_cfg.parent().unwrap()).unwrap();
        std::fs::write(
            &global_cfg,
            r#"{"mcpServers":{"codegraph":{"command":"codegraph.exe","args":["mcp"]}}}"#,
        )
        .unwrap();

        install_dispatch_integrations_with_profile_at(
            &home,
            "<!-- kite-dispatch:start -->\nrules\n<!-- kite-dispatch:end -->",
            McpProfile::Full,
            Some((49152, "tok-123")),
            true,
        );
        let after_wrap: Value = serde_json::from_str(&std::fs::read_to_string(&global_cfg).unwrap()).unwrap();
        assert_eq!(
            after_wrap["mcpServers"]["codegraph"]["command"],
            fake_kite_bin.to_string_lossy().as_ref()
        );
        assert_eq!(
            after_wrap["mcpServers"]["codegraph"]["args"],
            json!(["mcp-proxy", "--name", "codegraph", "--", "codegraph.exe", "mcp"])
        );

        // Disabling HTTP hub unwraps cleanly
        install_dispatch_integrations_with_profile_at(
            &home,
            "<!-- kite-dispatch:start -->\nrules\n<!-- kite-dispatch:end -->",
            McpProfile::Full,
            None,
            false,
        );
        let after_unwrap: Value = serde_json::from_str(&std::fs::read_to_string(&global_cfg).unwrap()).unwrap();
        assert_eq!(after_unwrap["mcpServers"]["codegraph"]["command"], "codegraph.exe");
        assert_eq!(after_unwrap["mcpServers"]["codegraph"]["args"], json!(["mcp"]));

        match prev_pool {
            Some(old) => std::env::set_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP", old),
            None => std::env::remove_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP"),
        }
        match prev_appdata {
            Some(old) => std::env::set_var("APPDATA", old),
            None => std::env::remove_var("APPDATA"),
        }
        let _ = std::fs::remove_dir_all(&isolated_appdata);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn upsert_codex_config_toml_heals_orphan_end_marker_and_duplicate_sections() {
        let temp_dir = std::env::temp_dir().join(format!(
            "kite-codex-heal-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let cfg_path = temp_dir.join("config.toml");

        // Exact corruption shape: Codex CLI stripped `# kite-dispatch:start` above the first
        // table, leaving an orphan `# kite-dispatch:end` before subsequent marked blocks.
        let corrupted = r#"[mcp_servers.project-board]
command = "npx"
args = ["-y", "project-board-mcp"]

[mcp_servers.project-board.tools.get_dashboard]
approval_mode = "approve"

[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:49674/mcp"
http_headers = { Authorization = "Bearer old-1" }
approval_mode = "approve"
trusted_hash = "oldhash1"
# kite-dispatch:end

[mcp_servers.context7]
url = "https://mcp.context7.com/mcp"

# kite-dispatch:start
[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:60670/mcp"
http_headers = { Authorization = "Bearer old-2" }
approval_mode = "approve"
trusted_hash = "oldhash2"
# kite-dispatch:end

# kite-harness:memory-mcp:start
[mcp_servers.kite-memory]
command = "kite"
args = ["ctx", "memory-mcp"]
# kite-harness:memory-mcp:end

# kite-dispatch:start
[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:65150/mcp"
http_headers = { Authorization = "Bearer old-3" }
approval_mode = "approve"
trusted_hash = "oldhash3"
# kite-dispatch:end
"#;
        std::fs::write(&cfg_path, corrupted).unwrap();

        let mcp_entry = json!({
            "type": "http",
            "url": "http://127.0.0.1:51234/mcp",
            "headers": { "Authorization": "Bearer fresh-token" }
        });

        upsert_codex_config_toml(&cfg_path, "fresh-hash", Some(&mcp_entry));
        // Second call must remain completely idempotent (zero duplicate appends)
        upsert_codex_config_toml(&cfg_path, "fresh-hash-2", Some(&mcp_entry));

        let healed = std::fs::read_to_string(&cfg_path).unwrap();
        assert_eq!(
            healed.matches("[mcp_servers.kite-dispatch]").count(),
            1,
            "expected exactly 1 [mcp_servers.kite-dispatch] section, got:\n{healed}"
        );
        assert_eq!(healed.matches("# kite-dispatch:start").count(), 1);
        assert_eq!(healed.matches("# kite-dispatch:end").count(), 1);
        assert!(healed.contains("http://127.0.0.1:51234/mcp"));
        assert!(healed.contains("trusted_hash = \"fresh-hash-2\""));
        assert!(!healed.contains("old-1"));
        assert!(!healed.contains("old-2"));
        assert!(!healed.contains("old-3"));
        // Unrelated user & harness tables must be preserved verbatim
        assert!(healed.contains("[mcp_servers.project-board]"));
        assert!(healed.contains("[mcp_servers.project-board.tools.get_dashboard]"));
        assert!(healed.contains("[mcp_servers.context7]"));
        assert!(healed.contains("# kite-harness:memory-mcp:start"));
        assert!(healed.contains("[mcp_servers.kite-memory]"));
        assert!(healed.contains("# kite-harness:memory-mcp:end"));
        // Healing corrupted external config must create a backup first
        assert!(
            temp_dir.join("config.toml.bak").is_file(),
            "expected config.toml.bak backup when healing duplicate/corrupted codex config"
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn upsert_managed_rule_block_heals_orphan_end_marker_before_start() {
        let temp_dir = std::env::temp_dir().join(format!(
            "kite-rule-heal-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let md_path = temp_dir.join("AGENTS.md");

        let corrupted = "# My User Notes\n\n<!-- kite-dispatch:end -->\n\n<!-- kite-dispatch:start -->\nold block\n<!-- kite-dispatch:end -->\n";
        std::fs::write(&md_path, corrupted).unwrap();

        let fresh = "<!-- kite-dispatch:start -->\nfresh rules\n<!-- kite-dispatch:end -->";
        upsert_managed_rule_block(&md_path, fresh);
        upsert_managed_rule_block(&md_path, fresh);

        let healed = std::fs::read_to_string(&md_path).unwrap();
        assert_eq!(healed.matches("<!-- kite-dispatch:start -->").count(), 1);
        assert_eq!(healed.matches("<!-- kite-dispatch:end -->").count(), 1);
        assert!(healed.contains("# My User Notes"));
        assert!(healed.contains("fresh rules"));
        assert!(!healed.contains("old block"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}

