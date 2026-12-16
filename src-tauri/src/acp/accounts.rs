//! ACP account management and provider MCP server discovery.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Returns `true` when `name` looks like an Antigravity ACP per-session schema
/// cache directory ending with `_<8-hex-digits>` (e.g. `kite-dispatch_3619f333`).
pub(crate) fn is_hashed_acp_session_cache_name(name: &str) -> bool {
    let trimmed = name.trim();
    let Some((prefix, suffix)) = trimmed.rsplit_once('_') else {
        return false;
    };
    !prefix.is_empty()
        && suffix.len() == 8
        && suffix.bytes().all(|b| b.is_ascii_hexdigit())
}

fn collapse_doubled_server_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.len() >= 3 && trimmed.len() % 2 == 1 {
        let mid = trimmed.len() / 2;
        if trimmed.as_bytes()[mid] == b'_' {
            let left = &trimmed[..mid];
            let right = &trimmed[mid + 1..];
            if !left.is_empty() && left.eq_ignore_ascii_case(right) {
                return Some(left.to_string());
            }
        }
    }
    None
}

fn read_mcp_servers_object(path: &Path) -> Option<serde_json::Map<String, Value>> {
    let raw = std::fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    parsed
        .get("mcpServers")
        .or_else(|| parsed.get("mcp_servers"))
        .and_then(Value::as_object)
        .cloned()
}

fn is_mcp_entry_disabled_in_config(cfg: &Value) -> bool {
    cfg.as_object().is_some_and(|obj| {
        obj.get("disabled").and_then(Value::as_bool) == Some(true)
            || obj.get("enabled").and_then(Value::as_bool) == Some(false)
    })
}

fn extract_mcp_transport_label(cfg: &Value) -> &str {
    cfg.get("command")
        .or_else(|| cfg.get("url"))
        .or_else(|| cfg.get("serverUrl"))
        .or_else(|| cfg.get("server_url"))
        .or_else(|| cfg.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("stdio")
}

fn merge_plugin_metadata_into_server(existing: &mut Value, plugin_srv: &Value) {
    let Some(existing_obj) = existing.as_object_mut() else {
        return;
    };
    let is_builtin = existing_obj
        .get("builtin")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !is_builtin {
        let has_plugin_id = existing_obj
            .get("pluginId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !has_plugin_id {
            if let Some(pid) = plugin_srv
                .get("pluginId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                existing_obj.insert("pluginId".to_string(), Value::String(pid.to_string()));
            }
        }
    }
    if let Some(plugin_tools) = plugin_srv.get("tools").and_then(Value::as_array) {
        if !plugin_tools.is_empty() {
            let existing_len = existing_obj
                .get("tools")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            if existing_len == 0 || plugin_tools.len() > existing_len {
                existing_obj.insert("tools".to_string(), Value::Array(plugin_tools.clone()));
                existing_obj.insert("toolCount".to_string(), json!(plugin_tools.len()));
            }
        }
    }
}

pub fn user_home_dir() -> PathBuf {
    if let Ok(p) = std::env::var("USERPROFILE") {
        PathBuf::from(p)
    } else if let Ok(h) = std::env::var("HOME") {
        PathBuf::from(h)
    } else {
        PathBuf::from(".")
    }
}

/// Resolves the Antigravity ACP or CLI binary across standard installation paths.
pub fn resolve_antigravity_acp_binary() -> Option<PathBuf> {
    let mut candidates = Vec::new();

    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(&local).join("agy").join("bin").join("agy.exe"));
        candidates.push(PathBuf::from(&local).join("Programs").join("antigravity-acp").join("antigravity-acp.exe"));
    }
    if let Ok(user) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(&user).join(".gemini").join("antigravity").join("antigravity-acp.exe"));
    }

    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for segment in std::env::split_paths(&path_var) {
            let agy = segment.join("agy.exe");
            if agy.is_file() {
                return Some(agy);
            }
            let acp = segment.join("antigravity-acp.exe");
            if acp.is_file() {
                return Some(acp);
            }
        }
    }

    None
}

/// Discovers native MCP servers grouped by provider (Antigravity, Claude Code, Codex, Cursor, Gemini, OpenCode, and Kite built-in).
pub fn list_provider_mcp_servers_impl(request: Option<Value>) -> Value {
    let home = user_home_dir();
    list_provider_mcp_servers_with_home(&home, request)
}

pub fn list_provider_mcp_servers_with_home(home: &Path, request: Option<Value>) -> Value {
    let plugin_servers = crate::plugin_runtime::mcp_bridge::list_active_plugin_mcp_servers(&[]);
    list_provider_mcp_servers_with_home_and_plugins(home, request, plugin_servers)
}

fn list_provider_mcp_servers_with_home_and_plugins(
    home: &Path,
    request: Option<Value>,
    plugin_servers: Vec<Value>,
) -> Value {
    let filter_provider = request
        .as_ref()
        .and_then(|v| v.get("provider").or_else(|| v.get("engine")))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase());
    let mut providers: Vec<Value> = Vec::new();
    let mut all_servers: Vec<Value> = Vec::new();

    // Scan Antigravity schema cache (~/.gemini/antigravity-cli/mcp/*) first so both
    // Kite Native `kite-dispatch` and configured Antigravity servers can be enriched with tools,
    // while strictly skipping hashed ACP session caches (`_<8hex>`).
    let mut schema_tools: HashMap<String, (String, Vec<String>, String)> = HashMap::new();
    let agy_mcp_dir = home.join(".gemini").join("antigravity-cli").join("mcp");
    if agy_mcp_dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&agy_mcp_dir) {
            let mut dirs: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect();
            dirs.sort();
            for dir in dirs {
                let Some(dir_name) = dir.file_name().and_then(|n| n.to_str()).map(str::trim) else {
                    continue;
                };
                if dir_name.is_empty() || is_hashed_acp_session_cache_name(dir_name) {
                    continue;
                }
                let mut tools: Vec<String> = Vec::new();
                if let Ok(files) = std::fs::read_dir(&dir) {
                    for f in files.flatten() {
                        let path = f.path();
                        if path.extension().and_then(|e| e.to_str()) == Some("json") {
                            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                                tools.push(stem.to_string());
                            }
                        }
                    }
                }
                tools.sort();
                let canonical = crate::plugins::canonical_mcp_server_key(dir_name);
                let display_name = collapse_doubled_server_name(dir_name)
                    .unwrap_or_else(|| dir_name.to_string());
                let dir_str = dir.to_string_lossy().to_string();
                let should_insert = match schema_tools.get(&canonical) {
                    Some((_, existing_tools, _)) => tools.len() > existing_tools.len(),
                    None => true,
                };
                if should_insert {
                    schema_tools.insert(canonical, (display_name, tools, dir_str));
                }
            }
        }
    }

    // 1. Built-in Kite Native MCPs (Available to all providers)
    let kite_builtin = json!({
        "id": "mcp:kite:kite-tasks",
        "name": "kite-tasks",
        "provider": "kite",
        "providerLabel": "Kite Native",
        "transport": "stdio",
        "status": "connected",
        "builtin": true,
        "description": "Local workspace task board & ticket orchestration MCP server.",
        "toolCount": 5,
        "tools": ["list_tasks", "get_task", "create_task", "update_task", "add_task_comment"],
        "sourcePath": "kite mcp tasks"
    });
    all_servers.push(kite_builtin.clone());

    let dispatch_tools = schema_tools
        .get("kite-dispatch")
        .map(|(_, tools, _)| tools.clone())
        .unwrap_or_default();
    let kite_dispatch_builtin = json!({
        "id": "mcp:kite:kite-dispatch",
        "name": "kite-dispatch",
        "provider": "kite",
        "providerLabel": "Kite Native",
        "transport": "http",
        "status": "connected",
        "builtin": true,
        "description": "Kite subagent, swarm, browser, Android & context orchestration MCP server.",
        "toolCount": dispatch_tools.len(),
        "tools": dispatch_tools,
        "sourcePath": "kite dispatch mcp"
    });
    all_servers.push(kite_dispatch_builtin);

    // 2. Antigravity Native MCPs (real config files + plugins + non-duplicate schema dirs)
    let mut agy_servers: Vec<Value> = Vec::new();
    let mut seen_agy_canonical: HashSet<String> = HashSet::new();
    let mut configured_plugin_keys: HashSet<String> = HashSet::new();

    let agy_config_candidates = [
        (
            home.join(".gemini").join("config").join("mcp_config.json"),
            "~/.gemini/config/mcp_config.json",
        ),
        (
            home.join(".gemini")
                .join("antigravity-cli")
                .join("mcp_config.json"),
            "~/.gemini/antigravity-cli/mcp_config.json",
        ),
        (
            home.join(".gemini")
                .join("antigravity")
                .join("mcp_config.json"),
            "~/.gemini/antigravity/mcp_config.json",
        ),
        (
            home.join(".gemini").join("settings.json"),
            "~/.gemini/settings.json",
        ),
    ];

    for (cfg_path, cfg_label) in &agy_config_candidates {
        if !cfg_path.is_file() {
            continue;
        }
        let Some(obj) = read_mcp_servers_object(cfg_path) else {
            continue;
        };
        for (raw_name, cfg) in &obj {
            let name = raw_name.trim();
            if name.is_empty() || is_mcp_entry_disabled_in_config(cfg) {
                continue;
            }
            let canon = crate::plugins::canonical_mcp_server_key(name);
            if canon == "kite-dispatch" || !seen_agy_canonical.insert(canon.clone()) {
                continue;
            }
            let cmd = extract_mcp_transport_label(cfg);
            let tools = schema_tools
                .get(&canon)
                .map(|(_, t, _)| t.clone())
                .unwrap_or_default();
            let srv = json!({
                "id": format!("mcp:antigravity:{}", name),
                "name": name,
                "provider": "antigravity",
                "providerLabel": "Antigravity",
                "transport": cmd,
                "status": "configured",
                "builtin": false,
                "description": format!("Configured in {} ({})", cfg_label, cmd),
                "toolCount": tools.len(),
                "tools": tools,
                "sourcePath": cfg_path.to_string_lossy().to_string()
            });
            agy_servers.push(srv.clone());
            all_servers.push(srv);
        }
    }

    let agy_plugins_dir = home.join(".gemini").join("config").join("plugins");
    if agy_plugins_dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&agy_plugins_dir) {
            let mut plugin_dirs: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect();
            plugin_dirs.sort();
            for plugin_dir in plugin_dirs {
                let Some(dir_name) = plugin_dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(str::trim)
                else {
                    continue;
                };
                if dir_name.is_empty() || dir_name.eq_ignore_ascii_case("kite-dispatch") {
                    continue;
                }
                let plugin_mcp_path = plugin_dir.join("mcp_config.json");
                if !plugin_mcp_path.is_file() {
                    continue;
                }
                let Some(obj) = read_mcp_servers_object(&plugin_mcp_path) else {
                    continue;
                };
                for (raw_name, cfg) in &obj {
                    let entry_name = raw_name.trim();
                    if entry_name.is_empty() || is_mcp_entry_disabled_in_config(cfg) {
                        continue;
                    }
                    let server_name = if dir_name.eq_ignore_ascii_case(entry_name) {
                        entry_name.to_string()
                    } else {
                        format!("{dir_name}_{entry_name}")
                    };
                    let canon = crate::plugins::canonical_mcp_server_key(&server_name);
                    if canon == "kite-dispatch"
                        || entry_name.eq_ignore_ascii_case("kite-dispatch")
                        || !seen_agy_canonical.insert(canon.clone())
                    {
                        continue;
                    }
                    configured_plugin_keys.insert(canon.clone());
                    let entry_canon = crate::plugins::canonical_mcp_server_key(entry_name);
                    let tools = schema_tools
                        .get(&canon)
                        .or_else(|| schema_tools.get(&entry_canon))
                        .map(|(_, t, _)| t.clone())
                        .unwrap_or_default();
                    let cmd = extract_mcp_transport_label(cfg);
                    let srv = json!({
                        "id": format!("mcp:antigravity:{}", server_name),
                        "name": server_name,
                        "provider": "antigravity",
                        "providerLabel": "Antigravity",
                        "transport": cmd,
                        "status": "configured",
                        "builtin": false,
                        "description": format!("Configured in Antigravity plugin '{}' ({})", dir_name, cmd),
                        "toolCount": tools.len(),
                        "tools": tools,
                        "sourcePath": plugin_mcp_path.to_string_lossy().to_string()
                    });
                    agy_servers.push(srv.clone());
                    all_servers.push(srv);
                }
            }
        }
    }

    let mut remaining_schemas: Vec<(String, String, Vec<String>, String)> = schema_tools
        .into_iter()
        .map(|(canon, (display, tools, path))| (canon, display, tools, path))
        .collect();
    remaining_schemas.sort_by(|a, b| a.1.cmp(&b.1));

    for (canon_key, display_name, tools, dir_str) in remaining_schemas {
        if canon_key == "kite-dispatch" || seen_agy_canonical.contains(&canon_key) {
            continue;
        }
        let bare_suffix = format!("_{canon_key}");
        if configured_plugin_keys
            .iter()
            .any(|k| k.ends_with(&bare_suffix))
            || seen_agy_canonical
                .iter()
                .any(|k| k.ends_with(&bare_suffix))
        {
            continue;
        }
        let srv = json!({
            "id": format!("mcp:antigravity:{}", display_name),
            "name": display_name,
            "provider": "antigravity",
            "providerLabel": "Antigravity",
            "transport": "native-schema",
            "status": "ready",
            "builtin": false,
            "description": format!("Antigravity native MCP server ({} tools discovered)", tools.len()),
            "toolCount": tools.len(),
            "tools": tools,
            "sourcePath": dir_str
        });
        agy_servers.push(srv.clone());
        all_servers.push(srv);
    }

    providers.push(json!({
        "provider": "antigravity",
        "label": "Antigravity",
        "configPath": agy_mcp_dir.to_string_lossy().to_string(),
        "servers": agy_servers
    }));

    // 3. Claude Code Native MCPs (~/.claude.json)
    let mut claude_servers: Vec<Value> = Vec::new();
    let claude_path = home.join(".claude.json");
    if claude_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&claude_path) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                if let Some(obj) = parsed.get("mcpServers").and_then(|v| v.as_object()) {
                    for (name, cfg) in obj {
                        let cmd = cfg
                            .get("command")
                            .or_else(|| cfg.get("url"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("stdio");
                        let srv = json!({
                            "id": format!("mcp:claude-code:{}", name),
                            "name": name,
                            "provider": "claude-code",
                            "providerLabel": "Claude Code",
                            "transport": cmd,
                            "status": "configured",
                            "builtin": false,
                            "description": format!("Claude Code MCP server ({})", cmd),
                            "toolCount": 0,
                            "tools": [],
                            "sourcePath": claude_path.to_string_lossy().to_string()
                        });
                        claude_servers.push(srv.clone());
                        all_servers.push(srv);
                    }
                }
            }
        }
    }
    providers.push(json!({
        "provider": "claude-code",
        "label": "Claude Code",
        "configPath": claude_path.to_string_lossy().to_string(),
        "servers": claude_servers
    }));

    // 4. Codex Native MCPs (~/.codex/config.toml)
    let mut codex_servers: Vec<Value> = Vec::new();
    let codex_path = home.join(".codex").join("config.toml");
    if codex_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&codex_path) {
            let mut codex_order: Vec<String> = Vec::new();
            let mut codex_map: HashMap<String, (String, String, bool)> = HashMap::new();
            let mut active_codex_canon: Option<String> = None;

            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    continue;
                }
                if trimmed.starts_with('[') && trimmed.ends_with(']') {
                    active_codex_canon = None;
                    if let Some(rest) = trimmed.strip_prefix("[mcp_servers.") {
                        if let Some(name) = rest.strip_suffix(']') {
                            let clean = name.trim().trim_matches('"').trim_matches('\'');
                            if !clean.is_empty() && !clean.contains('.') {
                                let canon = crate::plugins::canonical_mcp_server_key(clean);
                                if canon == "kite-dispatch" || canon.is_empty() {
                                    continue;
                                }
                                if !codex_map.contains_key(&canon) {
                                    codex_order.push(canon.clone());
                                }
                                codex_map.insert(
                                    canon.clone(),
                                    (clean.to_string(), "toml".to_string(), false),
                                );
                                active_codex_canon = Some(canon);
                            }
                        }
                    }
                    continue;
                }
                if let Some(ref canon) = active_codex_canon {
                    if let Some((raw_k, raw_v)) = trimmed.split_once('=') {
                        let key = raw_k.trim();
                        let val = raw_v
                            .split('#')
                            .next()
                            .unwrap_or("")
                            .trim()
                            .trim_matches('"')
                            .trim_matches('\'');
                        if let Some((_, transport, disabled)) = codex_map.get_mut(canon) {
                            if (key == "enabled" && val.eq_ignore_ascii_case("false"))
                                || (key == "disabled" && val.eq_ignore_ascii_case("true"))
                            {
                                *disabled = true;
                            } else if key == "url" && !val.is_empty() {
                                *transport = "http".to_string();
                            } else if key == "command" && !val.is_empty() && *transport == "toml" {
                                *transport = "stdio".to_string();
                            }
                        }
                    }
                }
            }

            let source_path = codex_path.to_string_lossy().to_string();
            for canon in codex_order {
                let Some((clean, transport, disabled)) = codex_map.remove(&canon) else {
                    continue;
                };
                if disabled {
                    continue;
                }
                let srv = json!({
                    "id": format!("mcp:codex:{}", clean),
                    "name": clean,
                    "provider": "codex",
                    "providerLabel": "Codex",
                    "transport": transport,
                    "status": "configured",
                    "builtin": false,
                    "description": "Configured in ~/.codex/config.toml",
                    "toolCount": 0,
                    "tools": [],
                    "sourcePath": source_path
                });
                codex_servers.push(srv.clone());
                all_servers.push(srv);
            }
        }
    }
    providers.push(json!({
        "provider": "codex",
        "label": "Codex",
        "configPath": codex_path.to_string_lossy().to_string(),
        "servers": codex_servers
    }));

    // 5. Cursor Native MCPs (~/.cursor/mcp.json)
    let mut cursor_servers: Vec<Value> = Vec::new();
    let cursor_path = home.join(".cursor").join("mcp.json");
    if cursor_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&cursor_path) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                if let Some(obj) = parsed.get("mcpServers").and_then(|v| v.as_object()) {
                    for (name, cfg) in obj {
                        let cmd = cfg.get("command").or_else(|| cfg.get("url")).and_then(|v| v.as_str()).unwrap_or("stdio");
                        let srv = json!({
                            "id": format!("mcp:cursor:{}", name),
                            "name": name,
                            "provider": "cursor",
                            "providerLabel": "Cursor",
                            "transport": cmd,
                            "status": "configured",
                            "builtin": false,
                            "description": format!("Cursor MCP server ({})", cmd),
                            "toolCount": 0,
                            "tools": [],
                            "sourcePath": cursor_path.to_string_lossy().to_string()
                        });
                        cursor_servers.push(srv.clone());
                        all_servers.push(srv);
                    }
                }
            }
        }
    }
    providers.push(json!({
        "provider": "cursor",
        "label": "Cursor",
        "configPath": cursor_path.to_string_lossy().to_string(),
        "servers": cursor_servers
    }));

    // 6. Gemini CLI Native MCPs (~/.gemini/settings.json)
    let mut gemini_servers: Vec<Value> = Vec::new();
    let gemini_path = home.join(".gemini").join("settings.json");
    if gemini_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&gemini_path) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                if let Some(obj) = parsed.get("mcpServers").and_then(|v| v.as_object()) {
                    for (name, cfg) in obj {
                        let cmd = cfg.get("command").or_else(|| cfg.get("url")).and_then(|v| v.as_str()).unwrap_or("stdio");
                        let srv = json!({
                            "id": format!("mcp:gemini:{}", name),
                            "name": name,
                            "provider": "gemini",
                            "providerLabel": "Gemini CLI",
                            "transport": cmd,
                            "status": "configured",
                            "builtin": false,
                            "description": format!("Gemini CLI MCP server ({})", cmd),
                            "toolCount": 0,
                            "tools": [],
                            "sourcePath": gemini_path.to_string_lossy().to_string()
                        });
                        gemini_servers.push(srv.clone());
                        all_servers.push(srv);
                    }
                }
            }
        }
    }
    providers.push(json!({
        "provider": "gemini",
        "label": "Gemini CLI",
        "configPath": gemini_path.to_string_lossy().to_string(),
        "servers": gemini_servers
    }));

    // 7. OpenCode Native MCPs (~/.config/opencode/opencode.json)
    let mut opencode_servers: Vec<Value> = Vec::new();
    let opencode_path = home.join(".config").join("opencode").join("opencode.json");
    if opencode_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&opencode_path) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                if let Some(obj) = parsed.get("mcp").and_then(|v| v.as_object()) {
                    for (name, cfg) in obj {
                        let enabled = cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                        let cmd_str = cfg.get("command").and_then(|v| {
                            v.as_str().map(String::from).or_else(|| {
                                v.as_array().and_then(|arr| {
                                    let parts: Vec<&str> = arr.iter().filter_map(|x| x.as_str()).collect();
                                    if parts.is_empty() {
                                        None
                                    } else {
                                        Some(parts.join(" "))
                                    }
                                })
                            })
                        });
                        let url_str = cfg.get("url").and_then(|v| v.as_str()).map(String::from);
                        let entry_type = cfg.get("type").and_then(|v| v.as_str());
                        let transport = cmd_str
                            .as_deref()
                            .and_then(|s| s.split_whitespace().next())
                            .or(url_str.as_deref())
                            .or(entry_type)
                            .unwrap_or("stdio");
                        let detail = cmd_str
                            .as_deref()
                            .or(url_str.as_deref())
                            .or(entry_type)
                            .unwrap_or("stdio");
                        let status = if enabled { "configured" } else { "disabled" };
                        let srv = json!({
                            "id": format!("mcp:opencode:{}", name),
                            "name": name,
                            "provider": "opencode",
                            "providerLabel": "OpenCode",
                            "transport": transport,
                            "status": status,
                            "enabled": enabled,
                            "builtin": false,
                            "description": format!("OpenCode MCP server ({})", detail),
                            "toolCount": 0,
                            "tools": [],
                            "sourcePath": opencode_path.to_string_lossy().to_string()
                        });
                        opencode_servers.push(srv.clone());
                        all_servers.push(srv);
                    }
                }
            }
        }
    }
    providers.push(json!({
        "provider": "opencode",
        "label": "OpenCode",
        "configPath": opencode_path.to_string_lossy().to_string(),
        "servers": opencode_servers
    }));

    // 8. Active Extension / Plugin MCP servers (canonically deduplicated & merged)
    let mut added_plugin_servers: Vec<Value> = Vec::new();
    for srv in plugin_servers {
        let Some(srv_id) = srv.get("id").and_then(Value::as_str) else {
            continue;
        };
        let srv_canon = crate::plugins::canonical_mcp_server_key(srv_id);
        let mut matched = false;
        for existing in &mut all_servers {
            let Some(existing_id) = existing.get("id").and_then(Value::as_str) else {
                continue;
            };
            if existing_id == srv_id
                || (!srv_canon.is_empty()
                    && crate::plugins::canonical_mcp_server_key(existing_id) == srv_canon)
            {
                merge_plugin_metadata_into_server(existing, &srv);
                matched = true;
            }
        }
        if matched {
            for prov in &mut providers {
                if let Some(prov_servers) = prov.get_mut("servers").and_then(Value::as_array_mut) {
                    for existing in prov_servers {
                        let Some(existing_id) = existing.get("id").and_then(Value::as_str) else {
                            continue;
                        };
                        if existing_id == srv_id
                            || (!srv_canon.is_empty()
                                && crate::plugins::canonical_mcp_server_key(existing_id)
                                    == srv_canon)
                        {
                            merge_plugin_metadata_into_server(existing, &srv);
                        }
                    }
                }
            }
        } else {
            added_plugin_servers.push(srv.clone());
            all_servers.push(srv);
        }
    }
    if !added_plugin_servers.is_empty() {
        providers.push(json!({
            "provider": "plugins",
            "label": "Extensions",
            "configPath": crate::persist::roaming_app_dir()
                .join("plugins")
                .to_string_lossy()
                .to_string(),
            "servers": added_plugin_servers
        }));
    }

    let filtered_servers: Vec<Value> = if let Some(ref p) = filter_provider {
        all_servers
            .iter()
            .filter(|s| {
                let sp = s.get("provider").and_then(|v| v.as_str()).unwrap_or("");
                sp == p || sp == "kite"
            })
            .cloned()
            .collect()
    } else {
        all_servers.clone()
    };

    json!({
        "providers": providers,
        "servers": filtered_servers,
        "allServers": all_servers
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_mcp_discovery_parses_local_remote_and_disabled_entries() {
        let temp_home = std::env::temp_dir().join(format!(
            "kite-opencode-mcp-test-{}",
            uuid::Uuid::new_v4()
        ));
        let opencode_dir = temp_home.join(".config").join("opencode");
        std::fs::create_dir_all(&opencode_dir).expect("create temp opencode dir");
        let opencode_cfg = json!({
            "mcp": {
                "kite-tasks": {
                    "type": "local",
                    "command": ["kite", "mcp", "tasks"],
                    "enabled": true
                },
                "remote-ctx": {
                    "type": "remote",
                    "url": "https://mcp.example.com/sse",
                    "enabled": false
                },
                "default-enabled": {
                    "type": "local",
                    "command": ["npx", "-y", "@example/mcp"]
                }
            }
        });
        std::fs::write(
            opencode_dir.join("opencode.json"),
            serde_json::to_string_pretty(&opencode_cfg).unwrap(),
        )
        .expect("write opencode.json");

        let res = list_provider_mcp_servers_with_home(&temp_home, Some(json!({ "provider": "opencode" })));
        let providers = res["providers"].as_array().expect("providers array");
        let opencode = providers
            .iter()
            .find(|p| p.get("provider").and_then(|v| v.as_str()) == Some("opencode"))
            .expect("opencode provider");
        let opencode_servers = opencode["servers"].as_array().expect("opencode servers");
        assert_eq!(opencode_servers.len(), 3);

        let kite_tasks = opencode_servers
            .iter()
            .find(|s| s.get("name").and_then(|v| v.as_str()) == Some("kite-tasks"))
            .expect("kite-tasks server");
        assert_eq!(kite_tasks["id"], "mcp:opencode:kite-tasks");
        assert_eq!(kite_tasks["transport"], "kite");
        assert_eq!(kite_tasks["status"], "configured");
        assert_eq!(kite_tasks["enabled"], true);

        let remote_ctx = opencode_servers
            .iter()
            .find(|s| s.get("name").and_then(|v| v.as_str()) == Some("remote-ctx"))
            .expect("remote-ctx server");
        assert_eq!(remote_ctx["id"], "mcp:opencode:remote-ctx");
        assert_eq!(remote_ctx["transport"], "https://mcp.example.com/sse");
        assert_eq!(remote_ctx["status"], "disabled");
        assert_eq!(remote_ctx["enabled"], false);

        let default_enabled = opencode_servers
            .iter()
            .find(|s| s.get("name").and_then(|v| v.as_str()) == Some("default-enabled"))
            .expect("default-enabled server");
        assert_eq!(default_enabled["status"], "configured");
        assert_eq!(default_enabled["enabled"], true);

        let filtered = res["servers"].as_array().expect("filtered servers");
        assert!(filtered.iter().any(|s| s["id"] == "mcp:opencode:kite-tasks"));
        assert!(filtered.iter().any(|s| s["id"] == "mcp:kite:kite-tasks"));

        let _ = std::fs::remove_dir_all(&temp_home);
    }

    #[test]
    fn plugin_mcp_servers_merge_dedup_and_pass_provider_filter() {
        let temp_home = std::env::temp_dir().join(format!(
            "kite-plugin-mcp-acct-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&temp_home).expect("create temp home");

        let plugin_entries = vec![
            json!({
                "id": "mcp:kite:kite-tasks",
                "name": "kite-tasks",
                "provider": "kite",
                "providerLabel": "Extension",
                "transport": "stdio",
                "status": "configured",
                "builtin": false,
                "pluginId": "dup",
                "description": "Duplicate id should be skipped"
            }),
            json!({
                "id": "android-cli_adb",
                "name": "adb",
                "provider": "kite",
                "providerLabel": "Extension",
                "transport": "stdio",
                "status": "configured",
                "builtin": false,
                "pluginId": "android-cli",
                "description": "Extension 'Android CLI' stdio MCP server (adb-mcp)"
            }),
        ];

        let res = list_provider_mcp_servers_with_home_and_plugins(
            &temp_home,
            Some(json!({ "provider": "codex" })),
            plugin_entries,
        );
        let providers = res["providers"].as_array().expect("providers array");
        let plugins_prov = providers
            .iter()
            .find(|p| p.get("provider").and_then(|v| v.as_str()) == Some("plugins"))
            .expect("plugins provider entry");
        let prov_servers = plugins_prov["servers"].as_array().expect("plugins servers");
        assert_eq!(prov_servers.len(), 1);
        assert_eq!(prov_servers[0]["id"], "android-cli_adb");

        let all_servers = res["allServers"].as_array().expect("allServers array");
        assert_eq!(
            all_servers
                .iter()
                .filter(|s| s["id"] == "mcp:kite:kite-tasks")
                .count(),
            1
        );
        assert!(all_servers.iter().any(|s| s["id"] == "android-cli_adb"));

        let filtered = res["servers"].as_array().expect("filtered servers");
        assert!(filtered.iter().any(|s| s["id"] == "android-cli_adb"));

        // Without plugin servers, "plugins" provider entry is omitted.
        let empty_res = list_provider_mcp_servers_with_home_and_plugins(&temp_home, None, vec![]);
        let empty_providers = empty_res["providers"].as_array().unwrap();
        assert!(!empty_providers
            .iter()
            .any(|p| p.get("provider").and_then(|v| v.as_str()) == Some("plugins")));

        let _ = std::fs::remove_dir_all(&temp_home);
    }

    #[test]
    fn antigravity_discovery_filters_hashed_session_caches_and_deduplicates_plugins() {
        let temp_home = std::env::temp_dir().join(format!(
            "kite-agy-dedup-acct-test-{}",
            uuid::Uuid::new_v4()
        ));
        let mcp_cache = temp_home.join(".gemini").join("antigravity-cli").join("mcp");
        let plugins_root = temp_home.join(".gemini").join("config").join("plugins");

        // 10 hashed kite-dispatch_<8hex> + 5 hashed gentle-ai-engram_engram_<8hex>
        for i in 0..10 {
            let dir = mcp_cache.join(format!("kite-dispatch_3619f33{i}"));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("kite_batch_search.json"), "{}").unwrap();
        }
        for i in 0..5 {
            let dir = mcp_cache.join(format!("gentle-ai-engram_engram_5e5cd47{i}"));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("mem_search.json"), "{}").unwrap();
        }

        // Doubled kite-dispatch_kite-dispatch schema + bare engram + context7
        let doubled_dispatch = mcp_cache.join("kite-dispatch_kite-dispatch");
        std::fs::create_dir_all(&doubled_dispatch).unwrap();
        std::fs::write(doubled_dispatch.join("kite_batch_search.json"), "{}").unwrap();
        std::fs::write(doubled_dispatch.join("kite_outline.json"), "{}").unwrap();

        let bare_engram = mcp_cache.join("engram");
        std::fs::create_dir_all(&bare_engram).unwrap();
        std::fs::write(bare_engram.join("mem_save.json"), "{}").unwrap();
        std::fs::write(bare_engram.join("mem_search.json"), "{}").unwrap();

        let context7_dir = mcp_cache.join("context7");
        std::fs::create_dir_all(&context7_dir).unwrap();
        std::fs::write(context7_dir.join("query-docs.json"), "{}").unwrap();

        // Plugin configs: gentle-ai-engram (engram), supabase (mcp), kite-dispatch (kite-dispatch)
        let engram_plugin = plugins_root.join("gentle-ai-engram");
        std::fs::create_dir_all(&engram_plugin).unwrap();
        std::fs::write(
            engram_plugin.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "engram": { "command": "engram.exe", "args": ["mcp"] },
                    "disabled-tool": { "command": "x", "disabled": true }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let supabase_plugin = plugins_root.join("supabase");
        std::fs::create_dir_all(&supabase_plugin).unwrap();
        std::fs::write(
            supabase_plugin.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "mcp": { "type": "http", "url": "https://mcp.supabase.com/mcp" }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let dispatch_plugin = plugins_root.join("kite-dispatch");
        std::fs::create_dir_all(&dispatch_plugin).unwrap();
        std::fs::write(
            dispatch_plugin.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "kite-dispatch": { "type": "http", "url": "http://127.0.0.1:45210/mcp" }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        assert!(is_hashed_acp_session_cache_name("kite-dispatch_3619f333"));
        assert!(is_hashed_acp_session_cache_name("gentle-ai-engram_engram_5e5cd478"));
        assert!(!is_hashed_acp_session_cache_name("gentle-ai-engram_engram"));
        assert!(!is_hashed_acp_session_cache_name("_12345678"));
        assert!(!is_hashed_acp_session_cache_name("context7"));

        let plugin_entries = vec![
            json!({
                "id": "gentle-ai-engram_engram",
                "name": "engram",
                "provider": "kite",
                "providerLabel": "Extension",
                "transport": "stdio",
                "status": "configured",
                "builtin": false,
                "pluginId": "gentle-ai-engram",
                "tools": []
            }),
            json!({
                "id": "supabase_mcp",
                "name": "mcp",
                "provider": "kite",
                "providerLabel": "Extension",
                "transport": "http",
                "status": "configured",
                "builtin": false,
                "pluginId": "supabase",
                "tools": []
            }),
            json!({
                "id": "android-cli_adb",
                "name": "adb",
                "provider": "kite",
                "providerLabel": "Extension",
                "transport": "stdio",
                "status": "configured",
                "builtin": false,
                "pluginId": "android-cli",
                "tools": []
            }),
        ];

        let res = list_provider_mcp_servers_with_home_and_plugins(&temp_home, None, plugin_entries);
        let all_servers = res["allServers"].as_array().unwrap();

        // 0 hashed entries
        assert!(!all_servers.iter().any(|s| {
            let name = s["name"].as_str().unwrap_or("");
            is_hashed_acp_session_cache_name(name)
        }));

        // Exactly 1 kite-dispatch (builtin Kite Native, enriched from collapsed schema)
        let dispatches: Vec<&Value> = all_servers
            .iter()
            .filter(|s| s["name"] == "kite-dispatch")
            .collect();
        assert_eq!(dispatches.len(), 1);
        assert_eq!(dispatches[0]["id"], "mcp:kite:kite-dispatch");
        assert_eq!(dispatches[0]["builtin"], true);
        assert_eq!(dispatches[0]["toolCount"], 2);

        // Exactly 1 gentle-ai-engram_engram (with pluginId merged and tools from bare engram schema), 0 bare engram
        let engrams: Vec<&Value> = all_servers
            .iter()
            .filter(|s| s["name"].as_str().unwrap_or("").contains("engram"))
            .collect();
        assert_eq!(engrams.len(), 1);
        assert_eq!(engrams[0]["id"], "mcp:antigravity:gentle-ai-engram_engram");
        assert_eq!(engrams[0]["pluginId"], "gentle-ai-engram");
        assert_eq!(engrams[0]["toolCount"], 2);

        // Exactly 1 supabase_mcp (with pluginId merged)
        let supabases: Vec<&Value> = all_servers
            .iter()
            .filter(|s| s["name"] == "supabase_mcp")
            .collect();
        assert_eq!(supabases.len(), 1);
        assert_eq!(supabases[0]["id"], "mcp:antigravity:supabase_mcp");
        assert_eq!(supabases[0]["pluginId"], "supabase");

        // Exactly 1 context7
        let ctx7s: Vec<&Value> = all_servers
            .iter()
            .filter(|s| s["name"] == "context7")
            .collect();
        assert_eq!(ctx7s.len(), 1);
        assert_eq!(ctx7s[0]["id"], "mcp:antigravity:context7");
        assert_eq!(ctx7s[0]["toolCount"], 1);

        // Non-overlapping plugin server still present under plugins
        assert_eq!(
            all_servers
                .iter()
                .filter(|s| s["id"] == "android-cli_adb")
                .count(),
            1
        );
        // disabled-tool skipped
        assert!(!all_servers
            .iter()
            .any(|s| s["name"].as_str().unwrap_or("").contains("disabled-tool")));

        let _ = std::fs::remove_dir_all(&temp_home);
    }

    #[test]
    fn codex_mcp_discovery_deduplicates_duplicate_sections_and_skips_disabled() {
        let temp_home = std::env::temp_dir().join(format!(
            "kite-codex-mcp-dedup-test-{}",
            uuid::Uuid::new_v4()
        ));
        let codex_dir = temp_home.join(".codex");
        std::fs::create_dir_all(&codex_dir).expect("create temp codex dir");
        let codex_toml = r#"[mcp_servers.devhub]
command = "npx"
args = ["-y", "devhub"]

[mcp_servers.devhub.tools.get_dashboard]
approval_mode = "approve"

[mcp_servers.context7]
url = "https://mcp.context7.com/mcp"

[mcp_servers.context7]
url = "https://mcp.context7.com/mcp"

[mcp_servers.disabled_srv]
command = "node"
enabled = false

[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:49674/mcp"

[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:60670/mcp"

[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:65150/mcp"
"#;
        std::fs::write(codex_dir.join("config.toml"), codex_toml).expect("write config.toml");

        let res = list_provider_mcp_servers_with_home_and_plugins(&temp_home, None, vec![]);
        let providers = res["providers"].as_array().expect("providers array");
        let codex = providers
            .iter()
            .find(|p| p.get("provider").and_then(|v| v.as_str()) == Some("codex"))
            .expect("codex provider");
        let codex_servers = codex["servers"].as_array().expect("codex servers");

        assert_eq!(
            codex_servers.len(),
            2,
            "expected only unique enabled non-builtin Codex servers (devhub, context7), got: {:?}",
            codex_servers
        );
        assert!(codex_servers.iter().any(|s| s["name"] == "devhub"));
        assert!(codex_servers.iter().any(|s| s["name"] == "context7" && s["transport"] == "http"));
        assert!(!codex_servers.iter().any(|s| s["name"] == "disabled_srv"));
        assert!(!codex_servers.iter().any(|s| s["name"] == "kite-dispatch"));

        // Global allServers should still have exactly 1 built-in kite-dispatch
        let all_servers = res["allServers"].as_array().unwrap();
        assert_eq!(
            all_servers
                .iter()
                .filter(|s| s["name"] == "kite-dispatch")
                .count(),
            1
        );

        let _ = std::fs::remove_dir_all(&temp_home);
    }
}
