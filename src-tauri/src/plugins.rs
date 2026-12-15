//! Kite Code — Native Plugin Ecosystem and Service Hub
//!
//! Exposes IPC commands for managing third-party plugins, auth state transitions,
//! credentials, and persistent connection records.

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

/// Validates a plugin slug/identifier: non-empty, <= 64 chars, ASCII lowercase,
/// digits, `-`, or `_` only (no path traversal or whitespace).
pub fn is_safe_plugin_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

pub fn is_active_state(state: &str) -> bool {
    matches!(
        state,
        "connected" | "needsReauth" | "connecting" | "disconnectPending"
    )
}

pub fn is_valid_state(state: &str) -> bool {
    matches!(
        state,
        "preview"
            | "unavailable"
            | "disconnected"
            | "connecting"
            | "connected"
            | "needsReauth"
            | "disconnectPending"
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginConnection {
    pub id: String,
    pub state: String,
    pub account: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginConfig {
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub read_only: Option<bool>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub custom_port: Option<u16>,
    #[serde(default)]
    pub enabled_providers: Option<Vec<String>>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PluginActionInner {
    #[serde(default = "default_schema_version", alias = "schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub action: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
enum PluginActionRequestHelper {
    Nested { request: PluginActionInner },
    Direct(PluginActionInner),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginActionRequest {
    #[serde(alias = "schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub action: String,
}

impl<'de> Deserialize<'de> for PluginActionRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let helper = PluginActionRequestHelper::deserialize(deserializer)?;
        let inner = match helper {
            PluginActionRequestHelper::Nested { request } => request,
            PluginActionRequestHelper::Direct(inner) => inner,
        };
        Ok(PluginActionRequest {
            schema_version: inner.schema_version,
            id: inner.id,
            action: inner.action,
        })
    }
}

pub fn load_connections_from_disk(path: &Path) -> Result<Vec<PluginConnection>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }

    let contents = fs::read_to_string(path).map_err(|e| format!("Failed to read plugins state: {e}"))?;
    if contents.trim().is_empty() {
        return Ok(Vec::new());
    }

    #[derive(Deserialize)]
    #[serde(untagged)]
    enum PersistedData {
        List(Vec<PluginConnection>),
        Map(HashMap<String, PluginConnection>),
    }

    let loaded_list: Vec<PluginConnection> = match serde_json::from_str::<PersistedData>(&contents) {
        Ok(PersistedData::List(list)) => list,
        Ok(PersistedData::Map(map)) => map.into_values().collect(),
        Err(_) => return Ok(Vec::new()),
    };

    let connections = loaded_list
        .into_iter()
        .filter(|item| is_safe_plugin_id(&item.id) && is_active_state(&item.state))
        .collect();

    Ok(connections)
}

pub fn save_connections_to_disk(path: &Path, connections: &[PluginConnection]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent directory for plugins state: {e}"))?;
    }
    let json_bytes = serde_json::to_string_pretty(connections).map_err(|e| format!("Failed to serialize plugins state: {e}"))?;
    fs::write(path, json_bytes).map_err(|e| format!("Failed to write plugins state file: {e}"))?;
    Ok(())
}

pub fn plugins_state_path(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().app_data_dir() {
        let p = dir.join("plugins_state.json");
        if p.exists() {
            return p;
        }
        let roaming_p = crate::persist::roaming_app_dir().join("plugins_state.json");
        if roaming_p.exists() {
            return roaming_p;
        }
        return p;
    }
    crate::persist::roaming_app_dir().join("plugins_state.json")
}

pub fn load_configs_from_disk(path: &Path) -> Result<HashMap<String, PluginConfig>, String> {
    if !path.exists() {
        return Ok(HashMap::new());
    }

    let contents = fs::read_to_string(path).map_err(|e| format!("Failed to read plugins config: {e}"))?;
    if contents.trim().is_empty() {
        return Ok(HashMap::new());
    }

    serde_json::from_str::<HashMap<String, PluginConfig>>(&contents)
        .map_err(|e| format!("Failed to parse plugins config: {e}"))
}

pub fn save_configs_to_disk(path: &Path, configs: &HashMap<String, PluginConfig>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent directory for plugins config: {e}"))?;
    }
    let json_bytes = serde_json::to_string_pretty(configs).map_err(|e| format!("Failed to serialize plugins config: {e}"))?;
    fs::write(path, json_bytes).map_err(|e| format!("Failed to write plugins config file: {e}"))?;
    Ok(())
}

pub fn plugins_config_path(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().app_data_dir() {
        let p = dir.join("plugins_config.json");
        if p.exists() {
            return p;
        }
        let roaming_p = crate::persist::roaming_app_dir().join("plugins_config.json");
        if roaming_p.exists() {
            return roaming_p;
        }
        return p;
    }
    crate::persist::roaming_app_dir().join("plugins_config.json")
}

static STATE_LOCK: Mutex<()> = Mutex::new(());

pub fn plugin_connections_direct(app: tauri::AppHandle) -> Result<Vec<PluginConnection>, String> {
    let _guard = STATE_LOCK.lock().map_err(|e| format!("State lock poisoned: {e}"))?;
    let path = plugins_state_path(&app);
    load_connections_from_disk(&path)
}

#[tauri::command]
pub async fn plugin_connections(app: tauri::AppHandle) -> Result<Vec<PluginConnection>, String> {
    tauri::async_runtime::spawn_blocking(move || plugin_connections_direct(app))
        .await
        .map_err(|e| format!("plugin_connections task failed: {e}"))?
}

pub fn plugin_connection_action_direct(
    app: tauri::AppHandle,
    request: PluginActionRequest,
) -> Result<(), String> {
    if !is_safe_plugin_id(&request.id) {
        return Err(format!("Invalid plugin id: '{}'", request.id));
    }

    let _guard = STATE_LOCK.lock().map_err(|e| format!("State lock poisoned: {e}"))?;
    let path = plugins_state_path(&app);
    let mut connections = load_connections_from_disk(&path)?;

    match request.action.as_str() {
        "connect" | "reconnect" => {
            let config_path = plugins_config_path(&app);
            let configs = load_configs_from_disk(&config_path).unwrap_or_default();
            let saved_cfg = configs.get(&request.id);
            let saved_account = saved_cfg
                .and_then(|c| c.account.as_deref())
                .map(str::trim)
                .filter(|a| !a.is_empty())
                .map(str::to_string);

            if let Some(conn) = connections.iter_mut().find(|c| c.id == request.id) {
                conn.state = "connected".to_string();
                if conn.account.as_deref().unwrap_or("").trim().is_empty() {
                    conn.account = saved_account;
                }
                conn.message = None;
            } else {
                connections.push(PluginConnection {
                    id: request.id.clone(),
                    state: "connected".to_string(),
                    account: saved_account,
                    message: None,
                });
            }
        }
        "cancel" | "disconnect" => {
            connections.retain(|c| c.id != request.id);
        }
        "connecting" | "needsReauth" | "disconnectPending" => {
            if let Some(conn) = connections.iter_mut().find(|c| c.id == request.id) {
                conn.state = request.action.clone();
            } else {
                connections.push(PluginConnection {
                    id: request.id.clone(),
                    state: request.action.clone(),
                    account: None,
                    message: None,
                });
            }
        }
        other => {
            return Err(format!("Unknown plugin action: '{other}'"));
        }
    }

    save_connections_to_disk(&path, &connections)?;
    Ok(())
}

#[tauri::command]
pub async fn plugin_connection_action(
    app: tauri::AppHandle,
    request: PluginActionRequest,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || plugin_connection_action_direct(app, request))
        .await
        .map_err(|e| format!("plugin_connection_action task failed: {e}"))?
}

fn extract_plugin_id(request: &Option<Value>) -> Option<String> {
    let val = request.as_ref()?;
    if let Some(s) = val.as_str() {
        return Some(s.to_string());
    }
    let target = val.get("request").unwrap_or(val);
    if let Some(s) = target.as_str() {
        return Some(s.to_string());
    }
    target
        .get("pluginId")
        .or_else(|| target.get("plugin_id"))
        .or_else(|| target.get("id"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

pub fn get_plugin_config_from_path(
    config_path: &Path,
    pid: &str,
) -> Result<Option<PluginConfig>, String> {
    let configs = load_configs_from_disk(config_path)?;
    Ok(configs.get(pid).cloned())
}

#[allow(non_snake_case)]
pub fn get_plugin_config_direct(
    app: tauri::AppHandle,
    request: Option<Value>,
    plugin_id: Option<String>,
    pluginId: Option<String>,
) -> Result<Option<PluginConfig>, String> {
    let _guard = STATE_LOCK.lock().map_err(|e| format!("State lock poisoned: {e}"))?;
    let pid = extract_plugin_id(&request)
        .or(plugin_id)
        .or(pluginId)
        .ok_or_else(|| "Missing plugin_id".to_string())?;

    let path = plugins_config_path(&app);
    get_plugin_config_from_path(&path, &pid)
}

#[allow(non_snake_case)]
#[tauri::command]
pub async fn get_plugin_config(
    app: tauri::AppHandle,
    request: Option<Value>,
    plugin_id: Option<String>,
    pluginId: Option<String>,
) -> Result<Option<PluginConfig>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        get_plugin_config_direct(app, request, plugin_id, pluginId)
    })
    .await
    .map_err(|e| format!("get_plugin_config task failed: {e}"))?
}

#[allow(non_snake_case)]
fn extract_save_payload(
    request: &Option<Value>,
    plugin_id: Option<String>,
    pluginId: Option<String>,
    config: Option<PluginConfig>,
) -> Result<(String, PluginConfig), String> {
    if let Some(val) = request {
        let target = val.get("request").unwrap_or(val);
        let pid = target
            .get("pluginId")
            .or_else(|| target.get("plugin_id"))
            .or_else(|| target.get("id"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| plugin_id.clone())
            .or_else(|| pluginId.clone());

        let cfg = target
            .get("config")
            .map(|c| serde_json::from_value::<PluginConfig>(c.clone()))
            .transpose()
            .map_err(|e| format!("Invalid plugin config: {e}"))?
            .or_else(|| config.clone());

        if let (Some(p), Some(c)) = (pid, cfg) {
            return Ok((p, c));
        }
    }

    let pid = plugin_id.or(pluginId).ok_or_else(|| "Missing plugin_id".to_string())?;
    let cfg = config.ok_or_else(|| "Missing config".to_string())?;
    Ok((pid, cfg))
}

pub fn save_plugin_config_paths(
    config_path: &Path,
    state_path: &Path,
    pid: &str,
    cfg: PluginConfig,
) -> Result<(), String> {
    if !is_safe_plugin_id(pid) {
        return Err(format!("Invalid plugin id: '{pid}'"));
    }

    let mut configs = load_configs_from_disk(config_path)?;
    configs.insert(pid.to_string(), cfg.clone());
    save_configs_to_disk(config_path, &configs)?;

    let has_key = cfg.api_key.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);
    let has_port = cfg.custom_port.map(|p| p > 0).unwrap_or(false);
    let account = cfg
        .account
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .map(str::to_string);

    let mut connections = load_connections_from_disk(state_path)?;
    if has_key || has_port {
        if let Some(conn) = connections.iter_mut().find(|c| c.id == pid) {
            conn.state = "connected".to_string();
            if conn.account.as_deref().unwrap_or("").trim().is_empty() {
                conn.account = account;
            }
            conn.message = None;
        } else {
            connections.push(PluginConnection {
                id: pid.to_string(),
                state: "connected".to_string(),
                account,
                message: None,
            });
        }
        save_connections_to_disk(state_path, &connections)?;
    }

    Ok(())
}

/// Migrates legacy credentials stored in `<app_dir>/plugins_config.json` for `dir_id`
/// into `<app_dir>/plugin_data/<dir_id>/.config.json` for any matching `schema` keys
/// not already present in the runtime config. Never deletes the legacy file.
pub fn migrate_legacy_plugin_config_to_runtime(
    app_dir: &Path,
    dir_id: &str,
    schema: &[crate::plugin_runtime::types::PluginConfigFieldSchema],
) -> usize {
    if schema.is_empty() || !is_safe_plugin_id(dir_id) {
        return 0;
    }

    let legacy_path = app_dir.join("plugins_config.json");
    let Ok(configs) = load_configs_from_disk(&legacy_path) else {
        return 0;
    };
    let Some(legacy) = configs
        .get(dir_id)
        .or_else(|| configs.iter().find(|(k, _)| k.eq_ignore_ascii_case(dir_id)).map(|(_, v)| v))
    else {
        return 0;
    };

    let plugin_data = app_dir.join("plugin_data").join(dir_id);
    let existing = crate::plugin_runtime::registry::load_plugin_config_values(&plugin_data);
    let mut updates = std::collections::BTreeMap::new();

    for field in schema {
        let key = field.key.trim();
        if key.is_empty() || existing.contains_key(key) {
            continue;
        }
        let upper = key.to_ascii_uppercase();
        let mapped = if upper == "API_KEY" || upper.ends_with("_API_KEY") || upper.ends_with("_TOKEN") {
            legacy
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        } else if upper == "ENDPOINT" || upper.ends_with("_ENDPOINT") {
            legacy
                .endpoint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        } else if upper == "LOCAL_PORT" || upper == "PORT" || upper.ends_with("_PORT") {
            legacy
                .custom_port
                .filter(|&p| p > 0)
                .map(|p| p.to_string())
        } else if upper == "ACCOUNT" || upper.ends_with("_ACCOUNT") {
            legacy
                .account
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        } else if upper == "READ_ONLY" {
            legacy
                .read_only
                .map(|b| if b { "true" } else { "false" }.to_string())
        } else {
            None
        };

        if let Some(val) = mapped {
            updates.insert(key.to_string(), val);
        }
    }

    if updates.is_empty() {
        return 0;
    }

    match crate::plugin_runtime::registry::save_plugin_config_values(&plugin_data, &updates, &[]) {
        Ok(_) => updates.len(),
        Err(_) => 0,
    }
}

#[allow(non_snake_case)]
pub fn save_plugin_config_direct(
    app: tauri::AppHandle,
    request: Option<Value>,
    plugin_id: Option<String>,
    pluginId: Option<String>,
    config: Option<PluginConfig>,
) -> Result<(), String> {
    let _guard = STATE_LOCK.lock().map_err(|e| format!("State lock poisoned: {e}"))?;
    let (pid, cfg) = extract_save_payload(&request, plugin_id, pluginId, config)?;
    let config_path = plugins_config_path(&app);
    let state_path = plugins_state_path(&app);
    save_plugin_config_paths(&config_path, &state_path, &pid, cfg)
}

#[allow(non_snake_case)]
#[tauri::command]
pub async fn save_plugin_config(
    app: tauri::AppHandle,
    request: Option<Value>,
    plugin_id: Option<String>,
    pluginId: Option<String>,
    config: Option<PluginConfig>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_plugin_config_direct(app, request, plugin_id, pluginId, config)
    })
    .await
    .map_err(|e| format!("save_plugin_config task failed: {e}"))?
}

/// Canonicalizes an MCP server identifier or plugin key by trimming,
/// lowercasing, stripping any leading `mcp:<provider>:` prefix, and collapsing
/// doubled self-prefixed names (`<x>_<x>` -> `<x>`).
pub fn canonical_mcp_server_key(raw: &str) -> String {
    let mut key = raw.trim().to_ascii_lowercase();
    if let Some(after_mcp) = key.strip_prefix("mcp:") {
        if let Some((provider, rest)) = after_mcp.split_once(':') {
            if !provider.trim().is_empty() && !rest.trim().is_empty() {
                key = rest.trim().to_string();
            }
        }
    }
    if key.len() >= 3 && key.len() % 2 == 1 {
        let mid = key.len() / 2;
        if key.as_bytes()[mid] == b'_' {
            let left = &key[..mid];
            let right = &key[mid + 1..];
            if !left.is_empty() && left == right {
                key = left.to_string();
            }
        }
    }
    key
}

/// Normalize a list of disabled plugin IDs (trimmed, lowercased, deduplicated).
pub fn normalize_disabled_plugins(disabled_plugin_ids: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in disabled_plugin_ids {
        let norm = raw.trim().to_ascii_lowercase();
        if !norm.is_empty() && !out.iter().any(|existing| existing == &norm) {
            out.push(norm);
        }
    }
    out
}

/// Return `true` if `plugin_id` (or its canonical alias / `mcp:<provider>:` form)
/// is present in `disabled_plugin_ids`.
pub fn is_plugin_disabled(disabled_plugin_ids: &[String], plugin_id: &str) -> bool {
    let target = plugin_id.trim().to_ascii_lowercase();
    if target.is_empty() {
        return false;
    }
    let target_canon = canonical_mcp_server_key(&target);
    disabled_plugin_ids.iter().any(|raw| {
        let norm = raw.trim().to_ascii_lowercase();
        if norm.is_empty() {
            return false;
        }
        if norm == target {
            return true;
        }
        let norm_canon = canonical_mcp_server_key(&norm);
        if norm_canon == target_canon || norm_canon == target || norm == target_canon {
            return true;
        }
        matches!(
            (target_canon.as_str(), norm_canon.as_str()),
            ("kite-dispatch" | "dispatch", "kite-dispatch" | "dispatch")
                | ("kite-ctx" | "ctx", "kite-ctx" | "ctx")
                | ("kite-tasks" | "tasks", "kite-tasks" | "tasks")
                | ("kite-diff" | "diff", "kite-diff" | "diff")
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fresh_install_returns_zero_connections() {
        let temp_dir = std::env::temp_dir().join(format!("kite_fresh_plugins_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let state_path = temp_dir.join("plugins_state.json");

        let conns = load_connections_from_disk(&state_path).unwrap();
        assert!(conns.is_empty(), "fresh install must not auto-seed 29 stubs");
        assert!(!state_path.exists(), "loading missing state must not write stubs to disk");
    }

    #[test]
    fn test_legacy_state_drops_stubs_and_keeps_only_active_connections() {
        let temp_dir = std::env::temp_dir().join(format!("kite_legacy_state_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let state_path = temp_dir.join("plugins_state.json");

        let mut legacy = Vec::new();
        for i in 0..24 {
            legacy.push(PluginConnection {
                id: format!("stub-{i}"),
                state: "disconnected".to_string(),
                account: None,
                message: None,
            });
        }
        for i in 0..2 {
            legacy.push(PluginConnection {
                id: format!("prev-{i}"),
                state: "preview".to_string(),
                account: None,
                message: None,
            });
            legacy.push(PluginConnection {
                id: format!("unavail-{i}"),
                state: "unavailable".to_string(),
                account: None,
                message: None,
            });
        }
        legacy.push(PluginConnection {
            id: "github".to_string(),
            state: "connected".to_string(),
            account: Some("my-org".to_string()),
            message: None,
        });

        save_connections_to_disk(&state_path, &legacy).unwrap();

        let loaded = load_connections_from_disk(&state_path).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "github");
        assert_eq!(loaded[0].state, "connected");
        assert_eq!(loaded[0].account.as_deref(), Some("my-org"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_is_safe_plugin_id_validation() {
        assert!(is_safe_plugin_id("github"));
        assert!(is_safe_plugin_id("google-stitch"));
        assert!(is_safe_plugin_id("my_plugin_2"));
        assert!(!is_safe_plugin_id(""));
        assert!(!is_safe_plugin_id("../etc/passwd"));
        assert!(!is_safe_plugin_id("foo/bar"));
        assert!(!is_safe_plugin_id("FooBar"));
        assert!(!is_safe_plugin_id(&"a".repeat(65)));
    }

    #[test]
    fn test_serialization_camel_case() {
        let conn = PluginConnection {
            id: "github".to_string(),
            state: "connected".to_string(),
            account: Some("my-org".to_string()),
            message: None,
        };
        let val = serde_json::to_value(&conn).unwrap();
        assert_eq!(val["id"], "github");
        assert_eq!(val["state"], "connected");
        assert_eq!(val["account"], "my-org");
        assert!(val["message"].is_null());
    }

    #[test]
    fn test_plugin_config_serialization_camel_case() {
        let cfg = PluginConfig {
            api_key: Some("sk-test-key-12345".to_string()),
            endpoint: Some("https://api.fal.ai/v1".to_string()),
            read_only: Some(true),
            account: Some("dev@kite.app".to_string()),
            custom_port: Some(9224),
            enabled_providers: Some(vec!["claude-code".to_string(), "antigravity".to_string()]),
        };
        let val = serde_json::to_value(&cfg).unwrap();
        assert_eq!(val["apiKey"], "sk-test-key-12345");
        assert_eq!(val["endpoint"], "https://api.fal.ai/v1");
        assert_eq!(val["readOnly"], true);
        assert_eq!(val["account"], "dev@kite.app");
        assert_eq!(val["customPort"], 9224);
        assert_eq!(val["enabledProviders"][0], "claude-code");
        assert_eq!(val["enabledProviders"][1], "antigravity");

        // Deserialization roundtrip
        let roundtrip: PluginConfig = serde_json::from_value(val).unwrap();
        assert_eq!(roundtrip, cfg);

        // Partial deserialization
        let partial_json = r#"{"apiKey": "abc-123"}"#;
        let partial_cfg: PluginConfig = serde_json::from_str(partial_json).unwrap();
        assert_eq!(partial_cfg.api_key, Some("abc-123".to_string()));
        assert_eq!(partial_cfg.endpoint, None);
        assert_eq!(partial_cfg.custom_port, None);
        assert_eq!(partial_cfg.enabled_providers, None);
    }

    #[test]
    fn test_action_request_deserialization() {
        // Direct camelCase
        let json_str = r#"{"schemaVersion": 1, "id": "github", "action": "connect"}"#;
        let req: PluginActionRequest = serde_json::from_str(json_str).unwrap();
        assert_eq!(req.schema_version, 1);
        assert_eq!(req.id, "github");
        assert_eq!(req.action, "connect");

        // Direct snake_case
        let json_str2 = r#"{"schema_version": 2, "id": "stripe", "action": "disconnect"}"#;
        let req2: PluginActionRequest = serde_json::from_str(json_str2).unwrap();
        assert_eq!(req2.schema_version, 2);
        assert_eq!(req2.id, "stripe");
        assert_eq!(req2.action, "disconnect");

        // Nested in request
        let json_str3 = r#"{"request": {"schemaVersion": 1, "id": "linear", "action": "cancel"}}"#;
        let req3: PluginActionRequest = serde_json::from_str(json_str3).unwrap();
        assert_eq!(req3.schema_version, 1);
        assert_eq!(req3.id, "linear");
        assert_eq!(req3.action, "cancel");
    }

    #[test]
    fn test_config_persistence_roundtrip() {
        let temp_dir = std::env::temp_dir().join(format!("kite_config_test_{}", std::process::id()));
        let config_path = temp_dir.join("plugins_config.json");

        let mut configs = HashMap::new();
        configs.insert(
            "github".to_string(),
            PluginConfig {
                api_key: Some("ghp_secrettoken".to_string()),
                endpoint: None,
                read_only: Some(false),
                account: Some("my-user".to_string()),
                custom_port: None,
                enabled_providers: None,
            },
        );
        configs.insert(
            "blender".to_string(),
            PluginConfig {
                api_key: None,
                endpoint: None,
                read_only: None,
                account: None,
                custom_port: Some(9224),
                enabled_providers: Some(vec!["antigravity".to_string()]),
            },
        );

        save_configs_to_disk(&config_path, &configs).unwrap();

        let loaded = load_configs_from_disk(&config_path).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded.get("github"), configs.get("github"));
        assert_eq!(loaded.get("blender"), configs.get("blender"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_save_plugin_config_upserts_connection_without_fake_accounts() {
        let temp_dir = std::env::temp_dir().join(format!("kite_autoconnect_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        let config_path = temp_dir.join("plugins_config.json");
        let state_path = temp_dir.join("plugins_state.json");

        let cfg = PluginConfig {
            api_key: Some("fal-key-999".to_string()),
            endpoint: None,
            read_only: None,
            account: None,
            custom_port: None,
            enabled_providers: None,
        };

        save_plugin_config_paths(&config_path, &state_path, "fal", cfg).unwrap();

        let updated_conns = load_connections_from_disk(&state_path).unwrap();
        let fal_conn = updated_conns.iter().find(|c| c.id == "fal").unwrap();
        assert_eq!(fal_conn.state, "connected");
        assert_eq!(fal_conn.account, None, "must never fabricate fake accounts");

        let loaded_cfg = get_plugin_config_from_path(&config_path, "fal").unwrap().unwrap();
        assert_eq!(loaded_cfg.api_key, Some("fal-key-999".to_string()));

        // Reject unsafe plugin IDs
        assert!(save_plugin_config_paths(
            &config_path,
            &state_path,
            "../bad",
            PluginConfig {
                api_key: None,
                endpoint: None,
                read_only: None,
                account: None,
                custom_port: None,
                enabled_providers: None,
            },
        )
        .is_err());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_migrate_legacy_plugin_config_to_runtime_is_idempotent() {
        use crate::plugin_runtime::registry::{load_plugin_config_values, save_plugin_config_values};
        use crate::plugin_runtime::types::PluginConfigFieldSchema;
        use std::collections::BTreeMap;

        let temp_dir = std::env::temp_dir().join(format!("kite_migrate_cfg_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let legacy_path = temp_dir.join("plugins_config.json");
        let mut legacy_map = HashMap::new();
        legacy_map.insert(
            "github".to_string(),
            PluginConfig {
                api_key: Some("ghp_legacy_123".to_string()),
                endpoint: Some("https://api.github.example/mcp".to_string()),
                read_only: Some(true),
                account: Some("acme-org".to_string()),
                custom_port: Some(8443),
                enabled_providers: None,
            },
        );
        save_configs_to_disk(&legacy_path, &legacy_map).unwrap();

        let schema = vec![
            PluginConfigFieldSchema {
                key: "GITHUB_TOKEN".to_string(),
                label: "GitHub Token".to_string(),
                description: None,
                placeholder: None,
                secret: true,
                required: true,
                default_value: None,
            },
            PluginConfigFieldSchema {
                key: "GITHUB_ENDPOINT".to_string(),
                label: "Endpoint".to_string(),
                description: None,
                placeholder: None,
                secret: false,
                required: false,
                default_value: None,
            },
            PluginConfigFieldSchema {
                key: "LOCAL_PORT".to_string(),
                label: "Local Port".to_string(),
                description: None,
                placeholder: None,
                secret: false,
                required: false,
                default_value: None,
            },
            PluginConfigFieldSchema {
                key: "ACCOUNT".to_string(),
                label: "Account".to_string(),
                description: None,
                placeholder: None,
                secret: false,
                required: false,
                default_value: None,
            },
            PluginConfigFieldSchema {
                key: "READ_ONLY".to_string(),
                label: "Read Only".to_string(),
                description: None,
                placeholder: None,
                secret: false,
                required: false,
                default_value: None,
            },
        ];

        // Pre-populate ACCOUNT in runtime .config.json so we verify existing keys are not overwritten.
        let plugin_data = temp_dir.join("plugin_data").join("github");
        let mut initial = BTreeMap::new();
        initial.insert("ACCOUNT".to_string(), "runtime-override".to_string());
        save_plugin_config_values(&plugin_data, &initial, &[]).unwrap();

        let migrated = migrate_legacy_plugin_config_to_runtime(&temp_dir, "github", &schema);
        assert_eq!(migrated, 4);
        assert!(legacy_path.exists(), "legacy plugins_config.json must not be deleted");

        let runtime_vals = load_plugin_config_values(&plugin_data);
        assert_eq!(runtime_vals.get("GITHUB_TOKEN").map(String::as_str), Some("ghp_legacy_123"));
        assert_eq!(
            runtime_vals.get("GITHUB_ENDPOINT").map(String::as_str),
            Some("https://api.github.example/mcp")
        );
        assert_eq!(runtime_vals.get("LOCAL_PORT").map(String::as_str), Some("8443"));
        assert_eq!(runtime_vals.get("ACCOUNT").map(String::as_str), Some("runtime-override"));
        assert_eq!(runtime_vals.get("READ_ONLY").map(String::as_str), Some("true"));

        // Second run must be idempotent (0 new keys written).
        let migrated_again = migrate_legacy_plugin_config_to_runtime(&temp_dir, "github", &schema);
        assert_eq!(migrated_again, 0);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_extract_payload_formats() {
        // Direct value
        let val1 = serde_json::json!({ "pluginId": "github" });
        assert_eq!(extract_plugin_id(&Some(val1)), Some("github".to_string()));

        // Nested request
        let val2 = serde_json::json!({ "request": { "plugin_id": "linear" } });
        assert_eq!(extract_plugin_id(&Some(val2)), Some("linear".to_string()));

        // String value
        let val3 = serde_json::json!("stripe");
        assert_eq!(extract_plugin_id(&Some(val3)), Some("stripe".to_string()));

        // Save payload wrapped
        let save_val = serde_json::json!({
            "request": {
                "pluginId": "fal",
                "config": {
                    "apiKey": "key123"
                }
            }
        });
        let (pid, cfg) = extract_save_payload(&Some(save_val), None, None, None).unwrap();
        assert_eq!(pid, "fal");
        assert_eq!(cfg.api_key, Some("key123".to_string()));
    }

    #[test]
    fn canonical_mcp_server_key_strips_provider_prefixes_and_collapses_doubled_names() {
        assert_eq!(
            canonical_mcp_server_key("  mcp:antigravity:supabase_mcp  "),
            "supabase_mcp"
        );
        assert_eq!(canonical_mcp_server_key("mcp:kite:kite-tasks"), "kite-tasks");
        assert_eq!(canonical_mcp_server_key("mcp:claude-code:github"), "github");
        assert_eq!(
            canonical_mcp_server_key("kite-dispatch_kite-dispatch"),
            "kite-dispatch"
        );
        assert_eq!(
            canonical_mcp_server_key("mcp:antigravity:kite-dispatch_kite-dispatch"),
            "kite-dispatch"
        );
        assert_eq!(
            canonical_mcp_server_key("gentle-ai-engram_engram"),
            "gentle-ai-engram_engram"
        );
        // Empty provider segment or missing server part is not stripped.
        assert_eq!(canonical_mcp_server_key("mcp::foo"), "mcp::foo");
        assert_eq!(
            canonical_mcp_server_key("mcp:antigravity:"),
            "mcp:antigravity:"
        );
    }

    #[test]
    fn is_plugin_disabled_matches_canonical_prefixes_doubled_names_and_builtin_aliases() {
        let disabled = normalize_disabled_plugins(&[
            "mcp:antigravity:supabase_mcp".to_string(),
            "mcp:kite:kite-tasks".to_string(),
            "mcp:antigravity:kite-dispatch_kite-dispatch".to_string(),
            "ctx".to_string(),
            "kite-diff".to_string(),
        ]);

        assert!(is_plugin_disabled(&disabled, "supabase_mcp"));
        assert!(is_plugin_disabled(&disabled, "mcp:antigravity:supabase_mcp"));
        assert!(is_plugin_disabled(&disabled, "kite-tasks"));
        assert!(is_plugin_disabled(&disabled, "tasks"));
        assert!(is_plugin_disabled(&disabled, "kite-dispatch"));
        assert!(is_plugin_disabled(&disabled, "dispatch"));
        assert!(is_plugin_disabled(&disabled, "kite-dispatch_kite-dispatch"));
        assert!(is_plugin_disabled(&disabled, "kite-ctx"));
        assert!(is_plugin_disabled(&disabled, "mcp:kite:diff"));
        assert!(!is_plugin_disabled(&disabled, "context7"));
    }
}
