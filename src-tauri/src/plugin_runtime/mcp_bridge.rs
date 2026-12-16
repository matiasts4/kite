//! Dynamic MCP bridge synchronizing discovered plugin MCP servers with Kite's
//! Shared Stdio MCP Hub and exposing active stdio/HTTP endpoints to agents and UI.

use crate::dispatch::mcp_hub::{
    register_pooled_http_server, register_pooled_server, unregister_pooled_http_server,
    unregister_pooled_server, SharedStdioMcpHub,
};
use crate::plugin_runtime::types::{DiscoveredPlugin, PluginMcpTransport};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHttpMcpEntry {
    pub id: String,
    pub plugin_id: String,
    pub server_name: String,
    pub url: String,
    pub headers: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SyncedStdioServer {
    id: String,
    plugin_id: String,
    plugin_name: String,
    plugin_label: String,
    server_name: String,
    command: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
    source_path: String,
    needs_config: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SyncedHttpServer {
    entry: PluginHttpMcpEntry,
    plugin_name: String,
    plugin_label: String,
    source_path: String,
    needs_config: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SyncedCatalogEntry {
    Stdio(SyncedStdioServer),
    Http(SyncedHttpServer),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProbedServerState {
    ok: bool,
    tool_names: Vec<String>,
    last_error: Option<String>,
    latency_ms: u64,
}

#[derive(Default)]
struct BridgeRegistryState {
    registered_stdio_ids: HashSet<String>,
    registered_http_ids: HashSet<String>,
    catalog: Vec<SyncedCatalogEntry>,
    http_servers: Vec<PluginHttpMcpEntry>,
    probed_states: HashMap<String, ProbedServerState>,
}

/// Thread-safe registry reconciling plugin MCP server declarations with the
/// shared stdio pool and active HTTP MCP server catalog.
pub struct PluginMcpBridge {
    sync_lock: Mutex<()>,
    state: Mutex<BridgeRegistryState>,
}

impl Default for PluginMcpBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl PluginMcpBridge {
    pub fn new() -> Self {
        Self {
            sync_lock: Mutex::new(()),
            state: Mutex::new(BridgeRegistryState::default()),
        }
    }

    pub fn sync_with_hub(&self, plugins: &[DiscoveredPlugin], hub: &SharedStdioMcpHub) {
        self.sync_with_all_ops(
            plugins,
            |name, command, args, env| hub.register_server(name, command, args, env),
            |name| {
                let _ = hub.unregister_server(name);
            },
            |name, url, headers| hub.register_http_server(name, url, headers),
            |name| {
                let _ = hub.unregister_http_server(name);
            },
        );
    }

    #[cfg(test)]
    fn sync_with_ops<R, U>(&self, plugins: &[DiscoveredPlugin], register: R, unregister: U)
    where
        R: FnMut(&str, &str, &[String], &[(String, String)]),
        U: FnMut(&str),
    {
        self.sync_with_all_ops(plugins, register, unregister, |_, _, _| {}, |_| {});
    }

    fn sync_with_all_ops<R, U, RH, UH>(
        &self,
        plugins: &[DiscoveredPlugin],
        mut register: R,
        mut unregister: U,
        mut register_http: RH,
        mut unregister_http: UH,
    ) where
        R: FnMut(&str, &str, &[String], &[(String, String)]),
        U: FnMut(&str),
        RH: FnMut(&str, &str, &[(String, String)]),
        UH: FnMut(&str),
    {
        let _sync_guard = self.sync_lock.lock().unwrap_or_else(|p| p.into_inner());

        let mut next_stdio_ids = HashSet::new();
        let mut next_http_ids = HashSet::new();
        let mut seen_catalog_ids = HashSet::new();
        let mut desired_stdio = Vec::new();
        let mut desired_http = Vec::new();
        let mut desired_http_ready = Vec::new();
        let mut desired_catalog = Vec::new();

        for plugin in plugins {
            if !plugin.enabled {
                continue;
            }
            let plugin_label = if !plugin.display_name.trim().is_empty() {
                plugin.display_name.trim().to_string()
            } else if !plugin.name.trim().is_empty() {
                plugin.name.trim().to_string()
            } else {
                plugin.dir_id.trim().to_string()
            };
            let source_path = plugin.root_path.to_string_lossy().to_string();

            for srv in &plugin.mcp_servers {
                let server_name = srv.server_name.trim().to_string();
                let plugin_id = if srv.plugin_id.trim().is_empty() {
                    plugin.dir_id.trim().to_string()
                } else {
                    srv.plugin_id.trim().to_string()
                };
                let id = {
                    let raw = srv.id.trim();
                    if raw.is_empty() {
                        format!("{plugin_id}_{server_name}")
                    } else {
                        raw.to_string()
                    }
                };
                if server_name.is_empty()
                    || id.is_empty()
                    || plugin.capabilities.reserved_builtin_mcp
                    || srv.reserved_builtin
                    || !seen_catalog_ids.insert(id.clone())
                {
                    continue;
                }

                match &srv.config {
                    PluginMcpTransport::Stdio { command, args, env } => {
                        let Some((resolved_cmd, resolved_args)) =
                            unwrap_kite_mcp_proxy_command(command, args)
                        else {
                            seen_catalog_ids.remove(&id);
                            continue;
                        };
                        let env_vec: Vec<(String, String)> =
                            env.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                        let entry = SyncedStdioServer {
                            id: id.clone(),
                            plugin_id,
                            plugin_name: plugin.name.clone(),
                            plugin_label: plugin_label.clone(),
                            server_name,
                            command: resolved_cmd,
                            args: resolved_args,
                            env: env_vec,
                            source_path: source_path.clone(),
                            needs_config: srv.needs_config,
                        };
                        if !srv.needs_config {
                            next_stdio_ids.insert(id);
                            desired_stdio.push(entry.clone());
                        }
                        desired_catalog.push(SyncedCatalogEntry::Stdio(entry));
                    }
                    PluginMcpTransport::Http { url, headers } => {
                        let clean_url = url.trim();
                        if clean_url.is_empty() {
                            seen_catalog_ids.remove(&id);
                            continue;
                        }
                        let http_entry = PluginHttpMcpEntry {
                            id: id.clone(),
                            plugin_id,
                            server_name,
                            url: clean_url.to_string(),
                            headers: headers.clone(),
                        };
                        if !srv.needs_config {
                            next_http_ids.insert(id);
                            desired_http.push(http_entry.clone());
                            desired_http_ready.push(http_entry.clone());
                        }
                        desired_catalog.push(SyncedCatalogEntry::Http(SyncedHttpServer {
                            entry: http_entry,
                            plugin_name: plugin.name.clone(),
                            plugin_label: plugin_label.clone(),
                            source_path: source_path.clone(),
                            needs_config: srv.needs_config,
                        }));
                    }
                }
            }
        }

        let (prev_stdio_ids, prev_http_ids) = {
            let guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
            (
                guard.registered_stdio_ids.clone(),
                guard.registered_http_ids.clone(),
            )
        };

        let mut stale_ids: Vec<String> = prev_stdio_ids
            .difference(&next_stdio_ids)
            .cloned()
            .collect();
        stale_ids.sort();
        for stale_id in &stale_ids {
            unregister(stale_id);
        }

        let mut stale_http_ids: Vec<String> = prev_http_ids
            .difference(&next_http_ids)
            .cloned()
            .collect();
        stale_http_ids.sort();
        for stale_id in &stale_http_ids {
            unregister_http(stale_id);
        }

        for stdio in &desired_stdio {
            register(&stdio.id, &stdio.command, &stdio.args, &stdio.env);
        }
        for http in &desired_http_ready {
            let headers_vec: Vec<(String, String)> = http
                .headers
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            register_http(&http.id, &http.url, &headers_vec);
        }

        let active_ready_keys: HashSet<String> = desired_catalog
            .iter()
            .filter_map(|entry| match entry {
                SyncedCatalogEntry::Stdio(s) if !s.needs_config => Some(s.id.to_ascii_lowercase()),
                SyncedCatalogEntry::Http(s) if !s.needs_config => {
                    Some(s.entry.id.to_ascii_lowercase())
                }
                _ => None,
            })
            .collect();

        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard.registered_stdio_ids = next_stdio_ids;
        guard.registered_http_ids = next_http_ids;
        guard.catalog = desired_catalog;
        guard.http_servers = desired_http;
        guard
            .probed_states
            .retain(|k, _| active_ready_keys.contains(k));
    }

    pub fn record_probe_result(
        &self,
        server_id: &str,
        ok: bool,
        tool_names: Vec<String>,
        last_error: Option<String>,
        latency_ms: u64,
    ) {
        let key = server_id.trim().to_ascii_lowercase();
        if key.is_empty() {
            return;
        }
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard.probed_states.insert(
            key,
            ProbedServerState {
                ok,
                tool_names,
                last_error,
                latency_ms,
            },
        );
    }

    pub fn list_active_servers(&self, disabled_plugin_ids: &[String]) -> Vec<Value> {
        let guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut out = Vec::new();
        for item in &guard.catalog {
            match item {
                SyncedCatalogEntry::Stdio(srv) => {
                    if is_server_disabled(
                        disabled_plugin_ids,
                        &srv.id,
                        &srv.plugin_id,
                        &srv.plugin_name,
                        &srv.server_name,
                    ) {
                        continue;
                    }
                    let probed = if srv.needs_config {
                        None
                    } else {
                        guard.probed_states.get(&srv.id.to_ascii_lowercase())
                    };
                    let status = if srv.needs_config {
                        "needs_config"
                    } else if let Some(p) = probed {
                        if p.ok { "connected" } else { "error" }
                    } else {
                        "configured"
                    };
                    let tools = probed.map(|p| p.tool_names.clone()).unwrap_or_default();
                    let tool_count = tools.len();
                    let last_error = probed.and_then(|p| p.last_error.clone());
                    let latency_ms = probed.map(|p| p.latency_ms);
                    out.push(json!({
                        "id": srv.id,
                        "name": srv.server_name,
                        "provider": "kite",
                        "providerLabel": "Extension",
                        "transport": "stdio",
                        "status": status,
                        "needsConfig": srv.needs_config,
                        "enabled": true,
                        "builtin": false,
                        "pluginId": srv.plugin_id,
                        "description": format!("Extension '{}' stdio MCP server ({})", srv.plugin_label, srv.command),
                        "toolCount": tool_count,
                        "tools": tools,
                        "lastError": last_error,
                        "latencyMs": latency_ms,
                        "sourcePath": srv.source_path,
                    }));
                }
                SyncedCatalogEntry::Http(srv) => {
                    if is_server_disabled(
                        disabled_plugin_ids,
                        &srv.entry.id,
                        &srv.entry.plugin_id,
                        &srv.plugin_name,
                        &srv.entry.server_name,
                    ) {
                        continue;
                    }
                    let probed = if srv.needs_config {
                        None
                    } else {
                        guard.probed_states.get(&srv.entry.id.to_ascii_lowercase())
                    };
                    let status = if srv.needs_config {
                        "needs_config"
                    } else if let Some(p) = probed {
                        if p.ok { "connected" } else { "error" }
                    } else {
                        "configured"
                    };
                    let tools = probed.map(|p| p.tool_names.clone()).unwrap_or_default();
                    let tool_count = tools.len();
                    let last_error = probed.and_then(|p| p.last_error.clone());
                    let latency_ms = probed.map(|p| p.latency_ms);
                    out.push(json!({
                        "id": srv.entry.id,
                        "name": srv.entry.server_name,
                        "provider": "kite",
                        "providerLabel": "Extension",
                        "transport": "http",
                        "status": status,
                        "needsConfig": srv.needs_config,
                        "enabled": true,
                        "builtin": false,
                        "pluginId": srv.entry.plugin_id,
                        "description": format!("Extension '{}' HTTP MCP server ({})", srv.plugin_label, srv.entry.url),
                        "toolCount": tool_count,
                        "tools": tools,
                        "lastError": last_error,
                        "latencyMs": latency_ms,
                        "sourcePath": srv.source_path,
                    }));
                }
            }
        }
        out
    }

    pub fn http_servers_for(&self, disabled_plugin_ids: &[String]) -> Vec<PluginHttpMcpEntry> {
        let guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .catalog
            .iter()
            .filter_map(|item| match item {
                SyncedCatalogEntry::Http(srv)
                    if !srv.needs_config
                        && !is_server_disabled(
                            disabled_plugin_ids,
                            &srv.entry.id,
                            &srv.entry.plugin_id,
                            &srv.plugin_name,
                            &srv.entry.server_name,
                        ) =>
                {
                    Some(srv.entry.clone())
                }
                _ => None,
            })
            .collect()
    }
}

fn is_server_disabled(
    disabled_plugin_ids: &[String],
    server_id: &str,
    plugin_id: &str,
    plugin_name: &str,
    server_name: &str,
) -> bool {
    crate::plugins::is_plugin_disabled(disabled_plugin_ids, plugin_id)
        || (!plugin_name.trim().is_empty()
            && crate::plugins::is_plugin_disabled(disabled_plugin_ids, plugin_name))
        || crate::plugins::is_plugin_disabled(disabled_plugin_ids, server_id)
        || (!server_name.trim().is_empty()
            && crate::plugins::is_plugin_disabled(disabled_plugin_ids, server_name))
}

static GLOBAL_PLUGIN_MCP_BRIDGE: OnceLock<PluginMcpBridge> = OnceLock::new();

pub fn global_plugin_mcp_bridge() -> &'static PluginMcpBridge {
    GLOBAL_PLUGIN_MCP_BRIDGE.get_or_init(PluginMcpBridge::new)
}

pub(crate) fn external_antigravity_mcp_pooling_opted_in_with(
    env_override: Option<&str>,
    mcp_http_hub_enabled: bool,
) -> bool {
    if !mcp_http_hub_enabled {
        return false;
    }
    !env_override.is_some_and(|raw| {
        matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "no" | "off"
        )
    })
}

/// Returns `true` by default whenever `RuntimeResourceSettings.mcp_http_hub_enabled`
/// is `true`, opting out only when `KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP` is
/// `"0" | "false" | "no" | "off"` (or `mcp_http_hub_enabled == false`).
pub fn external_antigravity_mcp_pooling_opted_in() -> bool {
    let env_val = std::env::var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP").ok();
    external_antigravity_mcp_pooling_opted_in_with(
        env_val.as_deref(),
        crate::native_agent::load_runtime_resource_settings().mcp_http_hub_enabled,
    )
}

fn command_stem_lower(command: &str) -> String {
    let cmd_trim = command.trim();
    Path::new(cmd_trim)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(cmd_trim)
        .trim()
        .to_ascii_lowercase()
}

fn is_kite_binary_stem(stem: &str) -> bool {
    matches!(stem, "kite" | "kite-code")
}

pub(crate) fn is_self_referential_command(command: &str, args: &[String]) -> bool {
    let cmd_stem = command_stem_lower(command);

    let lower_args: Vec<String> = args
        .iter()
        .map(|a| a.trim().to_ascii_lowercase())
        .filter(|a| !a.is_empty())
        .collect();

    if lower_args
        .first()
        .is_some_and(|first| first == "mcp-proxy")
    {
        return true;
    }

    if is_kite_binary_stem(&cmd_stem) {
        return true;
    }

    if matches!(
        cmd_stem.as_str(),
        "cmd" | "powershell" | "pwsh" | "sh" | "bash" | "zsh"
    ) {
        let joined = lower_args.join(" ");
        if joined.contains("kite mcp-serve")
            || joined.contains("kite.exe mcp-serve")
            || joined.contains("kite dispatch mcp")
            || joined.contains("kite.exe dispatch mcp")
            || joined.contains("kite ctx mcp-proxy")
            || joined.contains("kite.exe ctx mcp-proxy")
            || joined.contains("kite mcp-proxy")
            || joined.contains("kite.exe mcp-proxy")
        {
            return true;
        }
    }

    false
}

/// Unwraps any `kite mcp-proxy --name <hub_name> -- <orig_cmd> <orig_args...>` wrapper
/// around a plugin stdio command so `SharedStdioMcpHub` registers `<orig_cmd>` +
/// `<orig_args...>` directly and never self-recurses into `kite mcp-proxy`.
/// Returns `None` if `command` is empty or is a malformed `mcp-proxy` wrapper.
pub(crate) fn unwrap_kite_mcp_proxy_command(
    command: &str,
    args: &[String],
) -> Option<(String, Vec<String>)> {
    let mut current_cmd = command.trim().to_string();
    if current_cmd.is_empty() {
        return None;
    }
    let mut current_args = args.to_vec();

    loop {
        let cmd_stem = command_stem_lower(&current_cmd);
        let starts_with_proxy = current_args
            .first()
            .is_some_and(|a| a.trim().eq_ignore_ascii_case("mcp-proxy"));

        if is_kite_binary_stem(&cmd_stem) && starts_with_proxy {
            let sep_idx = current_args.iter().position(|a| a.trim() == "--")?;
            let orig_cmd = current_args.get(sep_idx + 1)?.trim().to_string();
            if orig_cmd.is_empty() {
                return None;
            }
            current_cmd = orig_cmd;
            current_args = current_args[sep_idx + 2..].to_vec();
            continue;
        }
        if starts_with_proxy {
            return None;
        }
        return Some((current_cmd, current_args));
    }
}

/// Unwraps `kite mcp-proxy --name <hub_name> -- <orig_cmd> <orig_args...>` so
/// `SharedStdioMcpHub` registers `<orig_cmd>` + `<orig_args...>` instead of
/// recursing into `kite mcp-proxy`. Returns `None` if the entry is self-referential
/// and cannot be unwrapped cleanly.
fn unwrap_or_filter_external_stdio_command(
    command: &str,
    args: &[String],
) -> Option<(String, Vec<String>)> {
    let (resolved_cmd, resolved_args) = unwrap_kite_mcp_proxy_command(command, args)?;
    if is_self_referential_command(&resolved_cmd, &resolved_args) {
        return None;
    }
    Some((resolved_cmd, resolved_args))
}

struct DiscoveredExternalStdio {
    name: String,
    command: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
}

fn parse_external_stdio_entries_with_unwrap(raw: &str) -> Vec<DiscoveredExternalStdio> {
    let clean = raw.trim_start_matches('\u{feff}');
    let Ok(parsed) = serde_json::from_str::<Value>(clean) else {
        return Vec::new();
    };
    let Some(map) = parsed
        .get("mcpServers")
        .or_else(|| parsed.get("mcp_servers"))
        .and_then(Value::as_object)
    else {
        return Vec::new();
    };

    let mut entries = Vec::new();
    for (raw_name, cfg_val) in map {
        let name = raw_name.trim();
        if name.is_empty() {
            continue;
        }
        let Some(obj) = cfg_val.as_object() else {
            continue;
        };
        if obj.get("disabled").and_then(Value::as_bool) == Some(true)
            || obj.get("enabled").and_then(Value::as_bool) == Some(false)
            || obj
                .get("reservedBuiltin")
                .or_else(|| obj.get("reserved_builtin"))
                .and_then(Value::as_bool)
                == Some(true)
        {
            continue;
        }

        let has_url = obj
            .get("url")
            .or_else(|| obj.get("serverUrl"))
            .or_else(|| obj.get("server_url"))
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());
        let is_remote_type = obj
            .get("type")
            .or_else(|| obj.get("transport"))
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|t| {
                matches!(
                    t.to_ascii_lowercase().as_str(),
                    "http" | "sse" | "streamable-http" | "streamable_http"
                )
            });
        if has_url || is_remote_type {
            continue;
        }

        let Some(command) = obj
            .get("command")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let args: Vec<String> = obj
            .get("args")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();

        let Some((effective_cmd, effective_args)) =
            unwrap_or_filter_external_stdio_command(command, &args)
        else {
            continue;
        };

        let mut env: Vec<(String, String)> = obj
            .get("env")
            .and_then(Value::as_object)
            .map(|env_obj| {
                env_obj
                    .iter()
                    .filter_map(|(k, v)| {
                        let key = k.trim();
                        if key.is_empty() {
                            return None;
                        }
                        let val = match v {
                            Value::String(s) => s.clone(),
                            Value::Number(n) => n.to_string(),
                            Value::Bool(b) => b.to_string(),
                            _ => return None,
                        };
                        Some((key.to_string(), val))
                    })
                    .collect()
            })
            .unwrap_or_default();
        env.sort_by(|a, b| a.0.cmp(&b.0));

        entries.push(DiscoveredExternalStdio {
            name: name.to_string(),
            command: effective_cmd,
            args: effective_args,
            env,
        });
    }
    entries
}

/// Non-destructively discovers external stdio MCP servers across all 4 standard
/// Gemini/Antigravity config paths in priority order (deduplicating by server name
/// and unwrapping `kite mcp-proxy` wrappers to prevent self-recursion), then
/// registers them into `hub` when `opt_in` is `true`.
pub fn sync_external_antigravity_mcp_servers_opt_in(
    home: &Path,
    opt_in: bool,
    hub: &SharedStdioMcpHub,
) -> Vec<String> {
    if !opt_in {
        return Vec::new();
    }
    let gemini_dir = home.join(".gemini");
    let config_paths = [
        gemini_dir.join("config").join("mcp_config.json"),
        gemini_dir.join("antigravity-cli").join("mcp_config.json"),
        gemini_dir.join("antigravity").join("mcp_config.json"),
        gemini_dir.join("settings.json"),
    ];

    let mut seen_names = HashSet::new();
    let mut registered = Vec::new();
    for path in &config_paths {
        if !path.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(path) else {
            continue;
        };
        for entry in parse_external_stdio_entries_with_unwrap(&raw) {
            if !seen_names.insert(entry.name.clone()) {
                continue;
            }
            hub.register_server(&entry.name, &entry.command, &entry.args, &entry.env);
            registered.push(entry.name);
        }
    }
    registered
}

/// Reconciles active enabled plugin Stdio servers with `SharedStdioMcpHub` and
/// updates the active HTTP MCP server list.
pub fn sync_plugin_mcp_hub(plugins: &[DiscoveredPlugin]) {
    global_plugin_mcp_bridge().sync_with_all_ops(
        plugins,
        register_pooled_server,
        |name| {
            let _ = unregister_pooled_server(name);
        },
        register_pooled_http_server,
        |name| {
            let _ = unregister_pooled_http_server(name);
        },
    );
    #[cfg(not(test))]
    if external_antigravity_mcp_pooling_opted_in() {
        if let Some(home) = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(std::path::PathBuf::from)
        {
            let _ = sync_external_antigravity_mcp_servers_opt_in(
                &home,
                true,
                crate::dispatch::mcp_hub::global_stdio_mcp_hub(),
            );
        }
    }
}

/// Lists active plugin MCP servers in `list_provider_mcp_servers_with_home` shape,
/// excluding any plugin disabled in `disabled_plugin_ids`.
pub fn list_active_plugin_mcp_servers(disabled_plugin_ids: &[String]) -> Vec<Value> {
    global_plugin_mcp_bridge().list_active_servers(disabled_plugin_ids)
}

/// Records the latest live probe metadata (tool names, health, latency) for a plugin MCP server.
pub fn record_plugin_mcp_probe_result(
    server_id: &str,
    ok: bool,
    tool_names: Vec<String>,
    last_error: Option<String>,
    latency_ms: u64,
) {
    global_plugin_mcp_bridge().record_probe_result(server_id, ok, tool_names, last_error, latency_ms);
}

/// Returns active HTTP MCP endpoints for enabled plugins not excluded by `disabled_plugin_ids`.
pub fn http_mcp_servers_for(disabled_plugin_ids: &[String]) -> Vec<PluginHttpMcpEntry> {
    global_plugin_mcp_bridge().http_servers_for(disabled_plugin_ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dispatch::mcp_hub::test_support::{make_mock_spawner, MockUpstreamMetrics};
    use crate::plugin_runtime::types::{
        PluginManifestFormat, PluginMcpServer, PluginSourceKind,
    };
    use std::path::PathBuf;
    use std::sync::atomic::Ordering;
    use std::sync::Arc;
    use std::time::Duration;

    static GLOBAL_BRIDGE_TEST_LOCK: Mutex<()> = Mutex::new(());

    struct GlobalBridgeResetGuard;
    impl Drop for GlobalBridgeResetGuard {
        fn drop(&mut self) {
            sync_plugin_mcp_hub(&[]);
        }
    }

    fn make_plugin(
        dir_id: &str,
        name: &str,
        enabled: bool,
        mcp_servers: Vec<PluginMcpServer>,
    ) -> DiscoveredPlugin {
        DiscoveredPlugin {
            dir_id: dir_id.to_string(),
            name: name.to_string(),
            display_name: name.to_string(),
            description: format!("{name} description"),
            version: None,
            author: None,
            homepage: None,
            repository: None,
            license: None,
            keywords: Vec::new(),
            suggested_prompts: Vec::new(),
            logo_data_uri: None,
            source: PluginSourceKind::GlobalKite,
            format: PluginManifestFormat::Native,
            root_path: PathBuf::from(format!("/plugins/{dir_id}")),
            data_path: PathBuf::from(format!("/plugin_data/{dir_id}")),
            enabled,
            manifest_disabled: !enabled,
            can_uninstall: true,
            has_hooks: false,
            hooks_path: None,
            sidecars: Vec::new(),
            mcp_servers,
            skills: Vec::new(),
            rules: Vec::new(),
            agents: Vec::new(),
            config_schema: Vec::new(),
            missing_required_config: Vec::new(),
            capabilities: crate::plugin_runtime::types::PluginCapabilities::default(), ui_contributions: Vec::new(),
        }
    }

    fn stdio_server(plugin_id: &str, name: &str, cmd: &str) -> PluginMcpServer {
        PluginMcpServer {
            id: format!("{plugin_id}_{name}"),
            server_name: name.to_string(),
            plugin_id: plugin_id.to_string(),
            config: PluginMcpTransport::Stdio {
                command: cmd.to_string(),
                args: vec!["--stdio".to_string()],
                env: BTreeMap::from([("TOKEN".to_string(), "abc".to_string())]),
            },
            needs_config: false,
            reserved_builtin: false,
        }
    }

    fn http_server(plugin_id: &str, name: &str, url: &str) -> PluginMcpServer {
        PluginMcpServer {
            id: format!("{plugin_id}_{name}"),
            server_name: name.to_string(),
            plugin_id: plugin_id.to_string(),
            config: PluginMcpTransport::Http {
                url: url.to_string(),
                headers: BTreeMap::from([("Authorization".to_string(), "Bearer tok".to_string())]),
            },
            needs_config: false,
            reserved_builtin: false,
        }
    }

    #[test]
    fn syncs_stdio_servers_with_hub_and_unregisters_disabled_or_removed() {
        let metrics = Arc::new(MockUpstreamMetrics::default());
        let hub = SharedStdioMcpHub::with_spawner(make_mock_spawner(Arc::clone(&metrics), 0));
        let bridge = PluginMcpBridge::new();

        let plugins_v1 = vec![
            make_plugin(
                "alpha",
                "Alpha",
                true,
                vec![
                    stdio_server("alpha", "tools", "alpha-bin"),
                    http_server("alpha", "remote", "http://127.0.0.1:9001/mcp"),
                ],
            ),
            make_plugin(
                "beta",
                "Beta",
                false,
                vec![stdio_server("beta", "hidden", "beta-bin")],
            ),
        ];

        bridge.sync_with_hub(&plugins_v1, &hub);
        assert!(hub.has_registered_server("alpha_tools"));
        assert!(!hub.has_registered_server("beta_hidden"));
        assert_eq!(hub.registered_server_count(), 1);

        // Spawn upstream to verify unregister cleanly shuts down live child.
        let resp = hub
            .forward_jsonrpc_blocking(
                "alpha_tools",
                "c1",
                &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
                Duration::from_secs(5),
            )
            .unwrap()
            .unwrap();
        assert_eq!(resp["id"], 1);
        assert_eq!(hub.active_upstream_count(), 1);

        let listed = bridge.list_active_servers(&[]);
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0]["id"], "alpha_tools");
        assert_eq!(listed[0]["name"], "tools");
        assert_eq!(listed[0]["provider"], "kite");
        assert_eq!(listed[0]["providerLabel"], "Extension");
        assert_eq!(listed[0]["transport"], "stdio");
        assert_eq!(listed[0]["status"], "configured");
        assert_eq!(listed[0]["builtin"], false);
        assert_eq!(listed[0]["pluginId"], "alpha");
        assert_eq!(listed[1]["id"], "alpha_remote");
        assert_eq!(listed[1]["transport"], "http");

        // Disable alpha and enable beta -> alpha_tools is unregistered + shut down, beta_hidden registered.
        let plugins_v2 = vec![
            make_plugin(
                "alpha",
                "Alpha",
                false,
                vec![
                    stdio_server("alpha", "tools", "alpha-bin"),
                    http_server("alpha", "remote", "http://127.0.0.1:9001/mcp"),
                ],
            ),
            make_plugin(
                "beta",
                "Beta",
                true,
                vec![stdio_server("beta", "hidden", "beta-bin")],
            ),
        ];

        bridge.sync_with_hub(&plugins_v2, &hub);
        assert!(!hub.has_registered_server("alpha_tools"));
        assert!(hub.has_registered_server("beta_hidden"));
        assert_eq!(hub.active_upstream_count(), 0);
        assert_eq!(metrics.shutdown_count.load(Ordering::SeqCst), 1);
        assert!(bridge.http_servers_for(&[]).is_empty());

        let listed_v2 = bridge.list_active_servers(&[]);
        assert_eq!(listed_v2.len(), 1);
        assert_eq!(listed_v2[0]["id"], "beta_hidden");
    }

    #[test]
    fn disabled_plugin_filtering_excludes_matching_plugin_and_server_ids() {
        let _lock = GLOBAL_BRIDGE_TEST_LOCK.lock().unwrap();
        let _reset = GlobalBridgeResetGuard;

        let plugins = vec![
            make_plugin(
                "android-cli",
                "Android CLI",
                true,
                vec![
                    stdio_server("android-cli", "adb", "adb-mcp"),
                    http_server("android-cli", "studio", "http://127.0.0.1:7777/mcp"),
                ],
            ),
            make_plugin(
                "figma-ext",
                "Figma",
                true,
                vec![http_server("figma-ext", "api", "https://mcp.figma.com/mcp")],
            ),
        ];

        sync_plugin_mcp_hub(&plugins);
        assert!(crate::dispatch::mcp_hub::global_stdio_mcp_hub().has_registered_server("android-cli_adb"));
        assert_eq!(list_active_plugin_mcp_servers(&[]).len(), 3);
        assert_eq!(http_mcp_servers_for(&[]).len(), 2);

        // Filtering by plugin.dir_id excludes both stdio and http servers for that plugin.
        let without_android = list_active_plugin_mcp_servers(&["android-cli".to_string()]);
        assert_eq!(without_android.len(), 1);
        assert_eq!(without_android[0]["id"], "figma-ext_api");

        let http_without_android = http_mcp_servers_for(&["android-cli".to_string()]);
        assert_eq!(http_without_android.len(), 1);
        assert_eq!(http_without_android[0].id, "figma-ext_api");

        // Filtering by plugin.name (case-insensitive) also excludes it.
        let without_figma = http_mcp_servers_for(&["figma".to_string()]);
        assert_eq!(without_figma.len(), 1);
        assert_eq!(without_figma[0].id, "android-cli_studio");

        // Filtering by individual server id hides only that server.
        let without_single = list_active_plugin_mcp_servers(&["android-cli_studio".to_string()]);
        assert_eq!(without_single.len(), 2);
        assert!(without_single.iter().any(|v| v["id"] == "android-cli_adb"));
        assert!(without_single.iter().any(|v| v["id"] == "figma-ext_api"));
    }

    #[test]
    fn external_antigravity_opt_in_discovery_registers_stdio_and_never_mutates_mcp_config() {
        let home = std::env::temp_dir().join(format!(
            "kite-ext-agy-mcp-optin-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let agy_dir = home.join(".gemini").join("antigravity");
        std::fs::create_dir_all(&agy_dir).unwrap();
        let config_path = agy_dir.join("mcp_config.json");

        let original_bytes = serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "kite-dispatch": {
                    "type": "http",
                    "url": "http://127.0.0.1:43210/mcp"
                },
                "self-kite-serve": {
                    "command": "kite",
                    "args": ["mcp-serve"]
                },
                "remote-sse": {
                    "url": "https://example.com/mcp"
                },
                "context7": {
                    "command": "npx",
                    "args": ["-y", "@upstash/context7-mcp"],
                    "env": { "API_KEY": "kept-intact" }
                },
                "filesystem": {
                    "command": "mcp-server-filesystem",
                    "args": ["."]
                }
            },
            "userCommentPreserved": "do-not-touch"
        }))
        .unwrap();
        std::fs::write(&config_path, &original_bytes).unwrap();
        let original_modified = std::fs::metadata(&config_path).unwrap().modified().unwrap();

        let hub = SharedStdioMcpHub::with_spawner(make_mock_spawner(
            Arc::new(MockUpstreamMetrics::default()),
            0,
        ));

        // 1. Opt-out prevents registration and leaves disk untouched.
        assert!(external_antigravity_mcp_pooling_opted_in_with(None, true));
        assert!(external_antigravity_mcp_pooling_opted_in_with(Some("1"), true));
        assert!(!external_antigravity_mcp_pooling_opted_in_with(Some("0"), true));
        assert!(!external_antigravity_mcp_pooling_opted_in_with(Some("false"), true));
        assert!(!external_antigravity_mcp_pooling_opted_in_with(Some("no"), true));
        assert!(!external_antigravity_mcp_pooling_opted_in_with(Some("off"), true));
        assert!(!external_antigravity_mcp_pooling_opted_in_with(None, false));

        {
            let _env_guard = GLOBAL_BRIDGE_TEST_LOCK.lock().unwrap();
            let prev = std::env::var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP").ok();
            std::env::remove_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP");
            assert_eq!(
                external_antigravity_mcp_pooling_opted_in(),
                crate::native_agent::load_runtime_resource_settings().mcp_http_hub_enabled
            );
            std::env::set_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP", "0");
            assert!(!external_antigravity_mcp_pooling_opted_in());
            match prev {
                Some(v) => std::env::set_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP", v),
                None => std::env::remove_var("KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP"),
            }
        }

        let skipped = sync_external_antigravity_mcp_servers_opt_in(&home, false, &hub);
        assert!(skipped.is_empty());
        assert_eq!(hub.registered_server_count(), 0);

        // 2. Opt-in registers external stdio servers while skipping kite-dispatch/HTTP/self-serve.
        let registered = sync_external_antigravity_mcp_servers_opt_in(&home, true, &hub);
        assert_eq!(
            registered,
            vec!["context7".to_string(), "filesystem".to_string()]
        );
        assert!(hub.has_registered_server("context7"));
        assert!(hub.has_registered_server("filesystem"));
        assert!(!hub.has_registered_server("kite-dispatch"));
        assert!(!hub.has_registered_server("self-kite-serve"));
        assert!(!hub.has_registered_server("remote-sse"));

        // 3. Verify mcp_config.json bytes and mtime on disk remain completely untouched.
        let after_bytes = std::fs::read_to_string(&config_path).unwrap();
        let after_modified = std::fs::metadata(&config_path).unwrap().modified().unwrap();
        assert_eq!(after_bytes, original_bytes);
        assert_eq!(after_modified, original_modified);

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn external_discovery_deduplicates_four_paths_by_priority_and_unwraps_mcp_proxy() {
        use crate::dispatch::mcp_hub::{PooledServerSpec, UpstreamSpawner};

        let home = std::env::temp_dir().join(format!(
            "kite-ext-agy-4paths-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let cfg_dir = home.join(".gemini").join("config");
        let cli_dir = home.join(".gemini").join("antigravity-cli");
        let agy_dir = home.join(".gemini").join("antigravity");
        let gemini_dir = home.join(".gemini");
        std::fs::create_dir_all(&cfg_dir).unwrap();
        std::fs::create_dir_all(&cli_dir).unwrap();
        std::fs::create_dir_all(&agy_dir).unwrap();

        // Priority 1: ~/.gemini/config/mcp_config.json (wrapped kite mcp-proxy engram + priority winner shared)
        std::fs::write(
            cfg_dir.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "engram": {
                        "command": "C:\\Program Files\\Kite Code\\kite.exe",
                        "args": ["mcp-proxy", "--name", "engram", "--", "engram.exe", "mcp"]
                    },
                    "shared": {
                        "command": "priority-1-cmd",
                        "args": ["--p1"]
                    },
                    "bad-proxy": {
                        "command": "kite.exe",
                        "args": ["mcp-proxy", "--name", "bad-proxy"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Priority 2: ~/.gemini/antigravity-cli/mcp_config.json
        std::fs::write(
            cli_dir.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "shared": {
                        "command": "priority-2-cmd",
                        "args": ["--p2"]
                    },
                    "cli-only": {
                        "command": "cli-tool",
                        "args": ["serve"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Priority 3: ~/.gemini/antigravity/mcp_config.json
        std::fs::write(
            agy_dir.join("mcp_config.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "agy-only": {
                        "command": "agy-tool",
                        "args": []
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Priority 4: ~/.gemini/settings.json
        std::fs::write(
            gemini_dir.join("settings.json"),
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "shared": {
                        "command": "priority-4-cmd",
                        "args": ["--p4"]
                    },
                    "settings-only": {
                        "command": "settings-tool",
                        "args": ["--stdio"]
                    },
                    "direct-kite": {
                        "command": "kite",
                        "args": ["mcp"]
                    },
                    "foreign-proxy": {
                        "command": "wrapper",
                        "args": ["mcp-proxy", "--name", "x"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let spawned_specs: Arc<Mutex<Vec<(String, String, Vec<String>)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&spawned_specs);
        let base_spawner = make_mock_spawner(Arc::new(MockUpstreamMetrics::default()), 0);
        let recording_spawner: UpstreamSpawner = Arc::new(move |spec: &PooledServerSpec| {
            recorded.lock().unwrap().push((
                spec.name.clone(),
                spec.command.clone(),
                spec.args.clone(),
            ));
            base_spawner(spec)
        });
        let hub = SharedStdioMcpHub::with_spawner(recording_spawner);

        let registered = sync_external_antigravity_mcp_servers_opt_in(&home, true, &hub);
        assert_eq!(
            registered,
            vec![
                "engram".to_string(),
                "shared".to_string(),
                "cli-only".to_string(),
                "agy-only".to_string(),
                "settings-only".to_string(),
            ]
        );
        assert!(!hub.has_registered_server("bad-proxy"));
        assert!(!hub.has_registered_server("direct-kite"));
        assert!(!hub.has_registered_server("foreign-proxy"));

        // Trigger spawn for unwrapped `engram` and priority-deduped `shared` to assert exact command/args.
        let _ = hub
            .forward_jsonrpc_blocking(
                "engram",
                "c1",
                &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
                Duration::from_secs(5),
            )
            .unwrap();
        let _ = hub
            .forward_jsonrpc_blocking(
                "shared",
                "c1",
                &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
                Duration::from_secs(5),
            )
            .unwrap();

        let specs = spawned_specs.lock().unwrap();
        assert_eq!(
            specs[0],
            (
                "engram".to_string(),
                "engram.exe".to_string(),
                vec!["mcp".to_string()],
            )
        );
        assert_eq!(
            specs[1],
            (
                "shared".to_string(),
                "priority-1-cmd".to_string(),
                vec!["--p1".to_string()],
            )
        );

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn plugin_bridge_unwraps_kite_mcp_proxy_wrapper_to_prevent_hub_self_recursion() {
        use crate::dispatch::mcp_hub::{PooledServerSpec, UpstreamSpawner};

        let spawned_specs: Arc<Mutex<Vec<(String, String, Vec<String>)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&spawned_specs);
        let base_spawner = make_mock_spawner(Arc::new(MockUpstreamMetrics::default()), 0);
        let recording_spawner: UpstreamSpawner = Arc::new(move |spec: &PooledServerSpec| {
            recorded.lock().unwrap().push((
                spec.name.clone(),
                spec.command.clone(),
                spec.args.clone(),
            ));
            base_spawner(spec)
        });
        let hub = SharedStdioMcpHub::with_spawner(recording_spawner);
        let bridge = PluginMcpBridge::new();

        let wrapped_plugin = make_plugin(
            "gentle-ai-engram",
            "gentle-ai-engram",
            true,
            vec![
                PluginMcpServer {
                    id: "gentle-ai-engram_engram".to_string(),
                    plugin_id: "gentle-ai-engram".to_string(),
                    server_name: "engram".to_string(),
                    config: PluginMcpTransport::Stdio {
                        command: "C:\\AppData\\Kite Code\\bin\\kite.exe".to_string(),
                        args: vec![
                            "mcp-proxy".to_string(),
                            "--name".to_string(),
                            "gentle-ai-engram_engram".to_string(),
                            "--".to_string(),
                            "C:\\Users\\PC\\go\\bin\\engram.exe".to_string(),
                            "mcp".to_string(),
                            "--tools=agent".to_string(),
                        ],
                        env: BTreeMap::new(),
                    },
                    needs_config: false,
                    reserved_builtin: false,
                },
                PluginMcpServer {
                    id: "gentle-ai-engram_bad".to_string(),
                    plugin_id: "gentle-ai-engram".to_string(),
                    server_name: "bad".to_string(),
                    config: PluginMcpTransport::Stdio {
                        command: "kite.exe".to_string(),
                        args: vec![
                            "mcp-proxy".to_string(),
                            "--name".to_string(),
                            "broken".to_string(),
                        ],
                        env: BTreeMap::new(),
                    },
                    needs_config: false,
                    reserved_builtin: false,
                },
            ],
        );

        bridge.sync_with_hub(&[wrapped_plugin], &hub);
        assert!(hub.has_registered_server("gentle-ai-engram_engram"));
        assert!(!hub.has_registered_server("gentle-ai-engram_bad"));

        let _ = hub
            .forward_jsonrpc_blocking(
                "gentle-ai-engram_engram",
                "c1",
                &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
                Duration::from_secs(5),
            )
            .unwrap();

        let specs = spawned_specs.lock().unwrap();
        assert_eq!(
            specs[0],
            (
                "gentle-ai-engram_engram".to_string(),
                "C:\\Users\\PC\\go\\bin\\engram.exe".to_string(),
                vec!["mcp".to_string(), "--tools=agent".to_string()],
            )
        );
    }

    #[test]
    fn skips_self_referential_kite_dispatch_http_plugin_and_disables_by_canonical_prefix() {
        let bridge = PluginMcpBridge::new();
        let mut reserved_plugin = make_plugin(
            "custom-builtin",
            "Custom Builtin",
            true,
            vec![
                http_server(
                    "custom-builtin",
                    "builtin-http",
                    "http://127.0.0.1:45210/mcp",
                ),
                stdio_server("custom-builtin", "builtin-stdio", "some-bin"),
            ],
        );
        reserved_plugin.capabilities.reserved_builtin_mcp = true;

        let mut server_reserved = http_server(
            "mixed-plugin",
            "reserved-srv",
            "http://127.0.0.1:45211/mcp",
        );
        server_reserved.reserved_builtin = true;

        let plugins = vec![
            reserved_plugin,
            make_plugin("mixed-plugin", "Mixed", true, vec![server_reserved]),
            make_plugin(
                "gentle-ai-engram",
                "gentle-ai-engram",
                true,
                vec![stdio_server("gentle-ai-engram", "engram", "engram.exe")],
            ),
        ];

        bridge.sync_with_ops(&plugins, |_, _, _, _| {}, |_| {});

        assert!(bridge.http_servers_for(&[]).is_empty());
        let active = bridge.list_active_servers(&[]);
        assert_eq!(active.len(), 1);
        assert_eq!(active[0]["id"], "gentle-ai-engram_engram");

        assert!(bridge
            .list_active_servers(&["mcp:antigravity:gentle-ai-engram_engram".to_string()])
            .is_empty());
        assert!(bridge
            .list_active_servers(&["mcp:antigravity:engram".to_string()])
            .is_empty());
    }

    #[test]
    fn plugin_without_reserved_builtin_is_not_blocked_by_hardcoded_name() {
        let bridge = PluginMcpBridge::new();
        let plugins = vec![make_plugin(
            "kite-dispatch",
            "kite-dispatch",
            true,
            vec![http_server(
                "kite-dispatch",
                "kite-dispatch",
                "http://127.0.0.1:45210/mcp",
            )],
        )];

        bridge.sync_with_ops(&plugins, |_, _, _, _| {}, |_| {});

        let active = bridge.list_active_servers(&[]);
        assert_eq!(active.len(), 1);
        assert_eq!(active[0]["id"], "kite-dispatch_kite-dispatch");
        assert_eq!(bridge.http_servers_for(&[]).len(), 1);
    }

    #[test]
    fn syncs_ready_http_servers_to_hub_and_skips_unconfigured_or_disabled() {
        let hub = SharedStdioMcpHub::new();
        let bridge = PluginMcpBridge::new();

        let mut unconfigured = http_server("remote-ui", "svc", "https://example.invalid/mcp");
        unconfigured.needs_config = true;
        let ready = http_server("ready-ui", "svc", "https://ready.invalid/mcp");

        let plugins_v1 = vec![
            make_plugin("remote-ui", "Remote UI", true, vec![unconfigured]),
            make_plugin("ready-ui", "Ready UI", true, vec![ready]),
        ];

        bridge.sync_with_hub(&plugins_v1, &hub);

        assert_eq!(
            hub.registered_http_server_names(),
            vec!["ready-ui_svc".to_string()]
        );
        assert!(hub.get_http_server("remote-ui_svc").is_none());

        let active = bridge.list_active_servers(&[]);
        assert_eq!(active.len(), 2);
        let unconf_row = active.iter().find(|v| v["id"] == "remote-ui_svc").unwrap();
        assert_eq!(unconf_row["status"], "needs_config");
        assert_eq!(unconf_row["needsConfig"], true);

        // Disable ready-ui -> unregistered from hub
        let plugins_v2 = vec![make_plugin("ready-ui", "Ready UI", false, vec![http_server("ready-ui", "svc", "https://ready.invalid/mcp")])];
        bridge.sync_with_hub(&plugins_v2, &hub);
        assert!(hub.registered_http_server_names().is_empty());
    }

    #[test]
    fn records_probed_tools_and_error_state_in_active_server_listing() {
        let bridge = PluginMcpBridge::new();
        let plugins = vec![make_plugin(
            "demo",
            "Demo",
            true,
            vec![
                http_server("demo", "api", "https://api.example.invalid/mcp"),
                stdio_server("demo", "cli", "npx"),
            ],
        )];
        bridge.sync_with_ops(&plugins, |_, _, _, _| {}, |_| {});

        bridge.record_probe_result(
            "demo_api",
            true,
            vec!["search_docs".to_string(), "get_item".to_string()],
            None,
            42,
        );
        bridge.record_probe_result(
            "demo_cli",
            false,
            Vec::new(),
            Some("connection refused".to_string()),
            15,
        );

        let listed = bridge.list_active_servers(&[]);
        let api = listed.iter().find(|v| v["id"] == "demo_api").unwrap();
        assert_eq!(api["status"], "connected");
        assert_eq!(api["toolCount"], 2);
        assert_eq!(api["tools"], json!(["search_docs", "get_item"]));
        assert_eq!(api["latencyMs"], 42);

        let cli = listed.iter().find(|v| v["id"] == "demo_cli").unwrap();
        assert_eq!(cli["status"], "error");
        assert_eq!(cli["toolCount"], 0);
        assert_eq!(cli["lastError"], "connection refused");

        // Removing plugin prunes stale probe cache cleanly.
        bridge.sync_with_ops(&[], |_, _, _, _| {}, |_| {});
        bridge.sync_with_ops(&plugins, |_, _, _, _| {}, |_| {});
        let after_reset = bridge.list_active_servers(&[]);
        let api_reset = after_reset.iter().find(|v| v["id"] == "demo_api").unwrap();
        assert_eq!(api_reset["status"], "configured");
        assert_eq!(api_reset["toolCount"], 0);
    }
}
