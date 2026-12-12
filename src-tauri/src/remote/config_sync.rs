use crate::agent_campaigns::{
    delete_campaign_in_conn, emit_campaigns_changed, is_system_pause_reason,
    list_campaigns_in_conn, upsert_campaign_in_conn, EvolutionCampaign,
};
use crate::agent_mind::{
    agents_root, load_agent_soul_at, sync_agent_instructions, write_agent_soul_at,
};
use crate::agent_playbooks::{
    load_playbooks_at, resolve_playbook_waves, save_playbooks_at, PlaybookDefinition,
};
use crate::agents::{
    load_agent_autonomy_config, save_agent_autonomy_config, strip_bundle_secrets_and_paths,
    AgentAutonomyConfig, KnowledgePackConfig,
};
use crate::persist::{
    app_state_get, app_state_set_checked, db_connection, get_agent_linked_skill_refs,
    is_daemon_process, list_agents_snapshot, set_agent_linked_skill_refs, state_path, AgentProfile,
};
use crate::remote::auth::{host_name, now_unix_ms};
use crate::remote::{current_app_locale, normalize_app_locale, set_app_locale};
use crate::subagent_settings::{
    normalize_settings, parse_subagent_settings_json, SubagentSettings, SUBAGENT_SETTINGS_KEY,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const PORTABLE_CONFIG_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSyncCounts {
    pub agents_added: usize,
    pub agents_updated: usize,
    pub playbooks_added: usize,
    pub playbooks_updated: usize,
    pub campaigns_added: usize,
    pub campaigns_updated: usize,
    pub preferences_updated: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PortableConfigSnapshot {
    pub schema_version: u32,
    pub exported_at_unix_ms: u64,
    pub source_host_name: String,
    pub agents: Vec<Value>,
    pub playbooks: Vec<Value>,
    pub campaigns: Vec<Value>,
    pub preferences: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSyncApplyResult {
    pub applied: bool,
    pub dry_run: bool,
    pub counts: ConfigSyncCounts,
    pub skipped_sensitive_count: usize,
    pub warnings: Vec<String>,
}

const SENSITIVE_KEY_EXACT: &[&str] = &[
    "token",
    "secret",
    "password",
    "apikey",
    "api_key",
    "credential",
    "credentials",
    "oauth",
    "refresh_token",
    "refreshtoken",
    "access_token",
    "accesstoken",
    "private_key",
    "privatekey",
    "devicetoken",
    "device_token",
    "runtoken",
    "run_token",
    "activethreadid",
    "active_thread_id",
    "authtoken",
    "auth_token",
    "sessiontoken",
    "session_token",
    "clientsecret",
    "client_secret",
    "apisecret",
    "api_secret",
];

const LOCAL_PATH_KEYS: &[&str] = &[
    "authorizedroots",
    "authorized_roots",
    "reporoot",
    "repo_root",
    "workspacepath",
    "workspace_path",
    "cwd",
    "worktreepath",
    "worktree_path",
    "basedir",
    "base_dir",
    "homedir",
    "home_dir",
];

fn is_sensitive_or_local_key(key: &str) -> bool {
    let normalized = key.trim().to_ascii_lowercase().replace('-', "_");
    if SENSITIVE_KEY_EXACT.contains(&normalized.as_str())
        || LOCAL_PATH_KEYS.contains(&normalized.as_str())
    {
        return true;
    }
    normalized.ends_with("_token")
        || normalized.ends_with("token")
        || normalized.ends_with("_secret")
        || normalized.ends_with("secret")
        || normalized.ends_with("_password")
        || normalized.ends_with("password")
        || normalized.ends_with("_api_key")
        || normalized.ends_with("apikey")
        || normalized.ends_with("_credential")
        || normalized.ends_with("credential")
        || normalized.ends_with("_credentials")
        || normalized.ends_with("credentials")
        || normalized.ends_with("_private_key")
        || normalized.ends_with("privatekey")
        || normalized.contains("oauth")
}

fn is_machine_local_path(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() {
        return false;
    }
    let bytes = s.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return true;
    }
    if s.starts_with(r"\\") {
        return true;
    }
    s == "/home"
        || s.starts_with("/home/")
        || s == "/Users"
        || s.starts_with("/Users/")
        || s == "/root"
        || s.starts_with("/root/")
}

fn is_path_stop_char(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '"' | '\'' | '`' | ',' | ')' | ']' | '>' | ';')
}

fn is_unc_path_prefix(rem: &str) -> bool {
    let Some(after_slashes) = rem.strip_prefix(r"\\") else {
        return false;
    };
    let mut host_len = 0usize;
    let mut saw_share_sep = false;
    for ch in after_slashes.chars() {
        if is_path_stop_char(ch) {
            break;
        }
        if ch == '\\' {
            saw_share_sep = host_len > 0;
            break;
        }
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
            host_len += 1;
        } else {
            return false;
        }
    }
    saw_share_sep
}

fn redact_unc_and_root_paths(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<(usize, char)> = raw.char_indices().collect();
    let mut ci = 0usize;
    while ci < chars.len() {
        let (byte_pos, ch) = chars[ci];
        let rem = &raw[byte_pos..];
        if rem.starts_with("/root/") || is_unc_path_prefix(rem) {
            out.push_str("<workspace>");
            while ci < chars.len() && !is_path_stop_char(chars[ci].1) {
                ci += 1;
            }
            continue;
        }
        out.push(ch);
        ci += 1;
    }
    out
}

const INLINE_SECRET_PREFIXES: &[&str] = &[
    "refresh_token",
    "refresh-token",
    "oauth_token",
    "oauth-token",
    "access_token",
    "access-token",
    "device_token",
    "device-token",
    "session_token",
    "session-token",
    "auth_token",
    "auth-token",
    "api_token",
    "api-token",
    "id_token",
    "id-token",
    "client_secret",
    "client-secret",
    "api_secret",
    "api-secret",
    "api_key",
    "api-key",
    "apikey",
    "private_key",
    "private-key",
    "password",
    "passwd",
    "secret",
    "token",
];

fn is_inline_key_boundary(prev: Option<char>) -> bool {
    match prev {
        None => true,
        Some(ch) => !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'),
    }
}

fn is_inline_value_stop_char(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '&' | ';' | ',' | ')' | ']' | '}' | '"' | '\'' | '`')
}

fn redact_inline_key_value_tokens(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut idx = 0usize;

    while idx < raw.len() {
        let prev_char = if idx == 0 {
            None
        } else {
            raw[..idx].chars().next_back()
        };
        let mut matched_end: Option<usize> = None;

        if is_inline_key_boundary(prev_char) {
            let rem_lower = &lower[idx..];
            for key in INLINE_SECRET_PREFIXES {
                if rem_lower.starts_with(key) {
                    let mut pos = idx + key.len();
                    while pos < bytes.len() && bytes[pos] == b' ' {
                        pos += 1;
                    }
                    if pos < bytes.len() && (bytes[pos] == b'=' || bytes[pos] == b':') {
                        pos += 1;
                        while pos < bytes.len() && bytes[pos] == b' ' {
                            pos += 1;
                        }
                        let quote = if pos < bytes.len()
                            && (bytes[pos] == b'"' || bytes[pos] == b'\'')
                        {
                            let q = bytes[pos];
                            pos += 1;
                            Some(q)
                        } else {
                            None
                        };
                        let val_start = pos;
                        while pos < raw.len() {
                            let ch = raw[pos..].chars().next().unwrap();
                            if let Some(q) = quote {
                                if ch as u32 == u32::from(q) {
                                    break;
                                }
                            } else if is_inline_value_stop_char(ch) {
                                break;
                            }
                            pos += ch.len_utf8();
                        }
                        if pos > val_start {
                            out.push_str(&raw[idx..val_start]);
                            out.push_str("[REDACTED]");
                            if let Some(q) = quote {
                                if pos < bytes.len() && bytes[pos] == q {
                                    out.push(q as char);
                                    pos += 1;
                                }
                            }
                            matched_end = Some(pos);
                            break;
                        }
                    }
                }
            }
        }

        if let Some(next_idx) = matched_end {
            idx = next_idx;
        } else {
            let ch = raw[idx..].chars().next().unwrap();
            out.push(ch);
            idx += ch.len_utf8();
        }
    }

    out
}

fn scrub_inline_string(raw: &str, skipped_sensitive_count: &mut usize) -> Option<String> {
    if is_machine_local_path(raw) {
        *skipped_sensitive_count += 1;
        return None;
    }
    let pass1 = strip_bundle_secrets_and_paths(raw);
    let pass2 = redact_unc_and_root_paths(&pass1);
    let pass3 = redact_inline_key_value_tokens(&pass2);
    if pass3 != raw {
        *skipped_sensitive_count += 1;
    }
    Some(pass3)
}

/// Recursively strips sensitive keys, credentials, and machine-local filesystem paths
/// from any portable JSON value, incrementing `skipped_sensitive_count` per scrubbed item.
pub fn scrub_portable_value(val: &Value, skipped_sensitive_count: &mut usize) -> Value {
    match val {
        Value::String(s) => match scrub_inline_string(s, skipped_sensitive_count) {
            Some(cleaned) => Value::String(cleaned),
            None => Value::Null,
        },
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                if let Value::String(s) = item {
                    if let Some(cleaned) = scrub_inline_string(s, skipped_sensitive_count) {
                        out.push(Value::String(cleaned));
                    }
                } else {
                    out.push(scrub_portable_value(item, skipped_sensitive_count));
                }
            }
            Value::Array(out)
        }
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                if is_sensitive_or_local_key(k) {
                    *skipped_sensitive_count += 1;
                    continue;
                }
                if let Value::String(s) = v {
                    if let Some(cleaned) = scrub_inline_string(s, skipped_sensitive_count) {
                        out.insert(k.clone(), Value::String(cleaned));
                    }
                } else {
                    out.insert(k.clone(), scrub_portable_value(v, skipped_sensitive_count));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn app_data_dir() -> PathBuf {
    state_path()
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn load_portable_subagent_settings() -> SubagentSettings {
    #[cfg(test)]
    {
        return app_state_get(SUBAGENT_SETTINGS_KEY)
            .map(|raw| parse_subagent_settings_json(&raw))
            .unwrap_or_default();
    }
    #[cfg(not(test))]
    {
        crate::subagent_settings::get_subagent_settings()
    }
}

fn save_portable_subagent_settings(input: SubagentSettings) -> Result<SubagentSettings, String> {
    #[cfg(test)]
    {
        let normalized = normalize_settings(input)?;
        let encoded = serde_json::to_string(&normalized)
            .map_err(|err| format!("Failed to serialize subagent settings: {err}"))?;
        app_state_set_checked(SUBAGENT_SETTINGS_KEY, &encoded)
            .map_err(|err| format!("Failed to save subagent settings: {err}"))?;
        return Ok(normalized);
    }
    #[cfg(not(test))]
    {
        crate::subagent_settings::save_subagent_settings(input)
    }
}

fn export_agent_entry(agent: &AgentProfile, mind_root: &Path) -> Result<Value, String> {
    let mut val = serde_json::to_value(agent)
        .map_err(|e| format!("Failed to serialize agent '{}': {e}", agent.id))?;
    let autonomy = load_agent_autonomy_config(&agent.id);
    let linked_skill_refs = get_agent_linked_skill_refs(&agent.id);
    let soul = load_agent_soul_at(mind_root, &agent.id)
        .ok()
        .and_then(|v| v.get("soul").and_then(Value::as_str).map(str::to_string))
        .filter(|s| !s.trim().is_empty());

    if let Some(obj) = val.as_object_mut() {
        obj.insert("toolPolicies".to_string(), json!(autonomy.tool_policies));
        obj.insert(
            "maxTurnsPerRun".to_string(),
            json!(autonomy.max_turns_per_run),
        );
        obj.insert(
            "maxDurationSecs".to_string(),
            json!(autonomy.max_duration_secs),
        );
        obj.insert(
            "failoverEngines".to_string(),
            json!(autonomy.failover_engines),
        );
        obj.insert(
            "knowledgePacks".to_string(),
            json!(autonomy.knowledge_packs),
        );
        obj.insert(
            "sensitivePathRules".to_string(),
            json!(autonomy.sensitive_path_rules),
        );
        obj.insert("linkedSkillRefs".to_string(), json!(linked_skill_refs));
        if let Some(soul_text) = soul {
            obj.insert("soul".to_string(), Value::String(soul_text));
        }
    }
    let mut ignored = 0usize;
    Ok(scrub_portable_value(&val, &mut ignored))
}

/// Exports a strictly portable configuration snapshot containing Agents (with SOULs and
/// autonomy policies), Playbooks, Evolution Campaigns, and portable preferences while
/// stripping all credentials and machine-local filesystem paths.
pub fn export_portable_config_snapshot() -> Result<PortableConfigSnapshot, String> {
    let mind_root = agents_root();
    let app_dir = app_data_dir();
    let mut skipped = 0usize;

    let agents_raw = list_agents_snapshot();
    let mut agents = Vec::with_capacity(agents_raw.len());
    for agent in &agents_raw {
        agents.push(export_agent_entry(agent, &mind_root)?);
    }

    let playbooks_raw = load_playbooks_at(&app_dir);
    let mut playbooks = Vec::with_capacity(playbooks_raw.len());
    for pb in &playbooks_raw {
        let val = serde_json::to_value(pb)
            .map_err(|e| format!("Failed to serialize playbook '{}': {e}", pb.id))?;
        playbooks.push(scrub_portable_value(&val, &mut skipped));
    }

    let campaigns_raw = {
        let conn = db_connection()
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())?;
        list_campaigns_in_conn(&conn, None)?
    };
    let mut campaigns = Vec::with_capacity(campaigns_raw.len());
    for camp in &campaigns_raw {
        let val = serde_json::to_value(camp)
            .map_err(|e| format!("Failed to serialize campaign '{}': {e}", camp.id))?;
        campaigns.push(scrub_portable_value(&val, &mut skipped));
    }

    let subagent_settings = load_portable_subagent_settings();
    let prefs_raw = json!({
        "locale": current_app_locale(),
        "subagentSettings": subagent_settings,
    });
    let preferences = scrub_portable_value(&prefs_raw, &mut skipped);

    Ok(PortableConfigSnapshot {
        schema_version: PORTABLE_CONFIG_SCHEMA_VERSION,
        exported_at_unix_ms: u64::try_from(now_unix_ms()).unwrap_or(0),
        source_host_name: host_name(),
        agents,
        playbooks,
        campaigns,
        preferences,
    })
}

fn opt_non_empty_str(obj: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = obj
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    None
}

fn string_vec_from_obj(obj: &Map<String, Value>, keys: &[&str]) -> Option<Vec<String>> {
    for key in keys {
        if let Some(arr) = obj.get(*key).and_then(Value::as_array) {
            let items: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            return Some(items);
        }
    }
    None
}

fn merge_preserving_local_places(
    existing: Option<&AgentProfile>,
    incoming: Option<Vec<String>>,
) -> Vec<String> {
    let mut merged: Vec<String> = Vec::new();
    if let Some(prev) = existing {
        for place in &prev.place_display_names {
            if is_machine_local_path(place) && !merged.iter().any(|p| p == place) {
                merged.push(place.clone());
            }
        }
    }
    if let Some(next_places) = incoming {
        for place in next_places {
            if !is_machine_local_path(&place) && !merged.iter().any(|p| p == &place) {
                merged.push(place);
            }
        }
    } else if let Some(prev) = existing {
        for place in &prev.place_display_names {
            if !merged.iter().any(|p| p == place) {
                merged.push(place.clone());
            }
        }
    }
    merged
}

fn build_agent_from_portable(
    obj: &Map<String, Value>,
    existing: Option<&AgentProfile>,
    fallback_order: i32,
) -> Result<AgentProfile, String> {
    let id = opt_non_empty_str(obj, &["id"])
        .ok_or_else(|| "Agent entry is missing a non-empty 'id'.".to_string())?;
    let name = opt_non_empty_str(obj, &["name"])
        .or_else(|| existing.map(|e| e.name.clone()))
        .unwrap_or_else(|| "Imported Agent".to_string());
    let engine = opt_non_empty_str(obj, &["engine"])
        .or_else(|| existing.map(|e| e.engine.clone()))
        .unwrap_or_else(|| "claude-code".to_string());
    let purpose = obj
        .get("purpose")
        .or_else(|| obj.get("brief"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| existing.map(|e| e.purpose.clone()))
        .unwrap_or_default();
    let brief = obj
        .get("brief")
        .or_else(|| obj.get("purpose"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| existing.map(|e| e.brief.clone()))
        .unwrap_or_else(|| purpose.clone());

    let incoming_places = string_vec_from_obj(obj, &["placeDisplayNames", "place_display_names"]);
    let place_display_names = merge_preserving_local_places(existing, incoming_places);

    let default_provider_options = obj
        .get("defaultProviderOptions")
        .and_then(Value::as_array)
        .cloned()
        .or_else(|| existing.map(|e| e.default_provider_options.clone()))
        .unwrap_or_default();
    let disabled_plugin_ids =
        string_vec_from_obj(obj, &["disabledPluginIds", "disabled_plugin_ids"])
            .or_else(|| existing.map(|e| e.disabled_plugin_ids.clone()))
            .unwrap_or_default();

    Ok(AgentProfile {
        id,
        name,
        engine,
        purpose,
        brief,
        avatar: obj
            .get("avatar")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| existing.and_then(|e| e.avatar.clone())),
        created_at_unix_ms: obj
            .get("createdAtUnixMs")
            .and_then(Value::as_i64)
            .or_else(|| existing.map(|e| e.created_at_unix_ms))
            .unwrap_or_else(now_unix_ms),
        pinned: obj
            .get("pinned")
            .and_then(Value::as_bool)
            .or_else(|| existing.map(|e| e.pinned))
            .unwrap_or(false),
        order: obj
            .get("order")
            .and_then(Value::as_i64)
            .map(|v| v as i32)
            .or_else(|| existing.map(|e| e.order))
            .unwrap_or(fallback_order),
        memory_budget: obj
            .get("memoryBudget")
            .and_then(Value::as_i64)
            .or_else(|| existing.and_then(|e| e.memory_budget)),
        reflection_mode: obj
            .get("reflectionMode")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| existing.and_then(|e| e.reflection_mode.clone())),
        allow_agent_scheduling: obj
            .get("allowAgentScheduling")
            .and_then(Value::as_bool)
            .or_else(|| existing.and_then(|e| e.allow_agent_scheduling)),
        allow_agent_messaging: obj
            .get("allowAgentMessaging")
            .and_then(Value::as_bool)
            .or_else(|| existing.and_then(|e| e.allow_agent_messaging)),
        default_mode: obj
            .get("defaultMode")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| existing.and_then(|e| e.default_mode.clone())),
        default_plan: obj
            .get("defaultPlan")
            .and_then(Value::as_bool)
            .or_else(|| existing.and_then(|e| e.default_plan)),
        default_model: obj
            .get("defaultModel")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| existing.and_then(|e| e.default_model.clone())),
        default_provider_options,
        place_display_names,
        disabled_plugin_ids,
        proactive_posture: obj
            .get("proactivePosture")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| existing.and_then(|e| e.proactive_posture.clone())),
    })
}

fn build_autonomy_from_portable(
    obj: &Map<String, Value>,
    existing: Option<&AgentAutonomyConfig>,
) -> AgentAutonomyConfig {
    let mut cfg = existing.cloned().unwrap_or_default();
    if let Some(policies) = obj.get("toolPolicies").and_then(Value::as_object) {
        let mut next = std::collections::BTreeMap::new();
        for (k, v) in policies {
            if let Some(s) = v.as_str() {
                next.insert(k.clone(), s.to_string());
            }
        }
        cfg.tool_policies = next;
    }
    if obj.contains_key("maxTurnsPerRun") {
        cfg.max_turns_per_run = obj
            .get("maxTurnsPerRun")
            .and_then(Value::as_u64)
            .map(|n| n as u32);
    }
    if obj.contains_key("maxDurationSecs") {
        cfg.max_duration_secs = obj.get("maxDurationSecs").and_then(Value::as_u64);
    }
    if let Some(failovers) = string_vec_from_obj(obj, &["failoverEngines", "failover_engines"]) {
        cfg.failover_engines = failovers;
    }
    if let Some(rules) = string_vec_from_obj(obj, &["sensitivePathRules", "sensitive_path_rules"]) {
        cfg.sensitive_path_rules = rules;
    }
    if let Some(packs) = obj.get("knowledgePacks").and_then(Value::as_array) {
        let prev_packs = existing
            .map(|e| e.knowledge_packs.as_slice())
            .unwrap_or(&[]);
        let mut parsed = Vec::new();
        for item in packs {
            if let Ok(mut pack) = serde_json::from_value::<KnowledgePackConfig>(item.clone()) {
                if pack.root_path.trim().is_empty() {
                    if let Some(prev) = prev_packs.iter().find(|p| {
                        (!pack.id.is_empty() && p.id == pack.id)
                            || (!pack.name.is_empty() && p.name == pack.name)
                    }) {
                        pack.root_path = prev.root_path.clone();
                    }
                }
                parsed.push(pack);
            }
        }
        cfg.knowledge_packs = parsed;
    }
    cfg
}

fn save_agents_direct_to_sqlite(
    agents: &[AgentProfile],
    replace_missing: bool,
) -> Result<(), String> {
    let mut conn = db_connection()
        .lock()
        .map_err(|_| "DB lock poisoned".to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO agents (
                    id, name, engine, purpose, avatar, created_at_unix_ms, pinned, sort_order,
                    memory_budget, reflection_mode, allow_agent_scheduling, allow_agent_messaging,
                    default_mode, default_plan, default_model, brief, default_provider_options,
                    place_display_names, disabled_plugin_ids, proactive_posture
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    engine = excluded.engine,
                    purpose = excluded.purpose,
                    avatar = excluded.avatar,
                    created_at_unix_ms = excluded.created_at_unix_ms,
                    pinned = excluded.pinned,
                    sort_order = excluded.sort_order,
                    memory_budget = excluded.memory_budget,
                    reflection_mode = excluded.reflection_mode,
                    allow_agent_scheduling = excluded.allow_agent_scheduling,
                    allow_agent_messaging = excluded.allow_agent_messaging,
                    default_mode = excluded.default_mode,
                    default_plan = excluded.default_plan,
                    default_model = excluded.default_model,
                    brief = excluded.brief,
                    default_provider_options = excluded.default_provider_options,
                    place_display_names = excluded.place_display_names,
                    disabled_plugin_ids = excluded.disabled_plugin_ids,
                    proactive_posture = excluded.proactive_posture",
            )
            .map_err(|e| e.to_string())?;
        for (index, agent) in agents.iter().enumerate() {
            let default_plan_str = agent.default_plan.map(|b| if b { "true" } else { "false" });
            let default_provider_opts_str = serde_json::to_string(&agent.default_provider_options)
                .unwrap_or_else(|_| "[]".into());
            let place_display_names_str =
                serde_json::to_string(&agent.place_display_names).unwrap_or_else(|_| "[]".into());
            let disabled_plugin_ids_str =
                serde_json::to_string(&agent.disabled_plugin_ids).unwrap_or_else(|_| "[]".into());
            let brief_str = if agent.brief.is_empty() {
                &agent.purpose
            } else {
                &agent.brief
            };
            stmt.execute(rusqlite::params![
                agent.id,
                agent.name,
                agent.engine,
                agent.purpose,
                agent.avatar,
                agent.created_at_unix_ms,
                if agent.pinned { 1i64 } else { 0i64 },
                index as i64,
                agent.memory_budget,
                agent.reflection_mode,
                agent
                    .allow_agent_scheduling
                    .map(|b| if b { 1i64 } else { 0i64 }),
                agent
                    .allow_agent_messaging
                    .map(|b| if b { 1i64 } else { 0i64 }),
                agent.default_mode,
                default_plan_str,
                agent.default_model,
                brief_str,
                default_provider_opts_str,
                place_display_names_str,
                disabled_plugin_ids_str,
                agent.proactive_posture,
            ])
            .map_err(|e| e.to_string())?;
        }
    }
    if replace_missing {
        let ids: Vec<&str> = agents.iter().map(|a| a.id.as_str()).collect();
        let json_ids = serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_string());
        tx.execute(
            "DELETE FROM agents WHERE id NOT IN (SELECT value FROM json_each(?1))",
            rusqlite::params![json_ids],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

fn sanitize_campaign_references(val: &mut Value) {
    let Some(focuses) = val.get_mut("focuses").and_then(Value::as_array_mut) else {
        return;
    };
    for focus in focuses {
        if let Some(refs) = focus.get_mut("references").and_then(Value::as_array_mut) {
            refs.retain(|r| {
                let label_ok = r
                    .get("label")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty());
                let path_ok = r
                    .get("urlOrPath")
                    .or_else(|| r.get("url_or_path"))
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty());
                label_ok && path_ok
            });
        }
    }
}

struct AgentSideEffects {
    id: String,
    linked_skill_refs: Option<Vec<String>>,
    autonomy: AgentAutonomyConfig,
    soul: Option<String>,
}

fn apply_agents_section(
    incoming_agents: &[Value],
    replace_mode: bool,
    dry_run: bool,
    counts: &mut ConfigSyncCounts,
    skipped_sensitive_count: &mut usize,
    warnings: &mut Vec<String>,
) -> Result<(), String> {
    let existing_list = list_agents_snapshot();
    let existing_map: HashMap<String, AgentProfile> = existing_list
        .iter()
        .map(|a| (a.id.clone(), a.clone()))
        .collect();
    let mut next_list: Vec<AgentProfile> = if replace_mode {
        Vec::new()
    } else {
        existing_list.clone()
    };
    let mut side_effects: Vec<AgentSideEffects> = Vec::new();
    let mut seen_ids = HashSet::new();

    for raw in incoming_agents {
        let scrubbed = scrub_portable_value(raw, skipped_sensitive_count);
        let Some(obj) = scrubbed.as_object() else {
            warnings.push("Skipped non-object agent entry in portable config snapshot.".into());
            continue;
        };
        let fallback_order = next_list.len() as i32;
        let existing_profile = opt_non_empty_str(obj, &["id"]).and_then(|id| existing_map.get(&id));
        let profile = match build_agent_from_portable(obj, existing_profile, fallback_order) {
            Ok(p) => p,
            Err(err) => {
                warnings.push(format!("Skipped invalid agent entry: {err}"));
                continue;
            }
        };
        if !seen_ids.insert(profile.id.clone()) {
            warnings.push(format!(
                "Skipped duplicate agent id '{}' in portable config snapshot.",
                profile.id
            ));
            continue;
        }

        if existing_profile.is_some() {
            counts.agents_updated += 1;
        } else {
            counts.agents_added += 1;
        }

        if let Some(pos) = next_list.iter().position(|a| a.id == profile.id) {
            next_list[pos] = profile.clone();
        } else {
            next_list.push(profile.clone());
        }

        if !dry_run {
            let prev_autonomy = existing_profile.map(|e| load_agent_autonomy_config(&e.id));
            let autonomy = build_autonomy_from_portable(obj, prev_autonomy.as_ref());
            let linked_skill_refs =
                string_vec_from_obj(obj, &["linkedSkillRefs", "linked_skill_refs"]);
            let soul = obj
                .get("soul")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            side_effects.push(AgentSideEffects {
                id: profile.id,
                linked_skill_refs,
                autonomy,
                soul,
            });
        }
    }

    if !dry_run {
        if is_daemon_process() {
            save_agents_direct_to_sqlite(&next_list, replace_mode)?;
        } else {
            {
                let mut guard = crate::persist::agents()
                    .lock()
                    .map_err(|_| "Agents store lock poisoned".to_string())?;
                *guard = next_list;
            }
            crate::persist::persist();
        }

        let mind_root = agents_root();
        for effect in side_effects {
            if let Some(refs) = effect.linked_skill_refs {
                if let Err(err) = set_agent_linked_skill_refs(&effect.id, &refs) {
                    warnings.push(format!(
                        "Could not save linked skills for agent '{}': {err}",
                        effect.id
                    ));
                }
            }
            if let Err(err) = save_agent_autonomy_config(&effect.id, &effect.autonomy) {
                warnings.push(format!(
                    "Could not save autonomy config for agent '{}': {err}",
                    effect.id
                ));
            }
            if let Some(soul_text) = effect.soul {
                if let Err(err) = write_agent_soul_at(&mind_root, &effect.id, &soul_text, None) {
                    warnings.push(format!(
                        "Could not write SOUL.md for agent '{}': {}",
                        effect.id, err.message
                    ));
                }
            } else {
                let _ = sync_agent_instructions(&mind_root, &effect.id);
            }
        }
    }
    Ok(())
}

fn apply_playbooks_section(
    incoming_playbooks: &[Value],
    replace_mode: bool,
    dry_run: bool,
    counts: &mut ConfigSyncCounts,
    skipped_sensitive_count: &mut usize,
    warnings: &mut Vec<String>,
) -> Result<(), String> {
    let dir = app_data_dir();
    let existing = load_playbooks_at(&dir);
    let existing_ids: HashSet<String> = existing.iter().map(|p| p.id.clone()).collect();
    let mut next_playbooks: Vec<PlaybookDefinition> =
        if replace_mode { Vec::new() } else { existing };
    let mut seen_ids = HashSet::new();

    for raw in incoming_playbooks {
        let scrubbed = scrub_portable_value(raw, skipped_sensitive_count);
        let Ok(def) = serde_json::from_value::<PlaybookDefinition>(scrubbed) else {
            warnings.push("Skipped malformed playbook entry in portable config snapshot.".into());
            continue;
        };
        if def.id.trim().is_empty() || def.name.trim().is_empty() {
            warnings.push("Skipped playbook with empty id or name.".into());
            continue;
        }
        if !def.stages.is_empty() {
            if let Err(err) = resolve_playbook_waves(&def) {
                warnings.push(format!("Skipped invalid playbook '{}': {err}", def.id));
                continue;
            }
        }
        if !seen_ids.insert(def.id.clone()) {
            warnings.push(format!(
                "Skipped duplicate playbook id '{}' in portable config snapshot.",
                def.id
            ));
            continue;
        }
        if existing_ids.contains(&def.id) {
            counts.playbooks_updated += 1;
        } else {
            counts.playbooks_added += 1;
        }
        if let Some(pos) = next_playbooks.iter().position(|p| p.id == def.id) {
            next_playbooks[pos] = def;
        } else {
            next_playbooks.push(def);
        }
    }

    if !dry_run {
        save_playbooks_at(&dir, &next_playbooks)?;
    }
    Ok(())
}

fn apply_campaigns_section(
    incoming_campaigns: &[Value],
    replace_mode: bool,
    dry_run: bool,
    counts: &mut ConfigSyncCounts,
    skipped_sensitive_count: &mut usize,
    warnings: &mut Vec<String>,
) -> Result<(), String> {
    let existing_list = {
        let conn = db_connection()
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())?;
        list_campaigns_in_conn(&conn, None)?
    };
    let existing_map: HashMap<String, EvolutionCampaign> = existing_list
        .iter()
        .map(|c| (c.id.clone(), c.clone()))
        .collect();

    let mut to_upsert: Vec<EvolutionCampaign> = Vec::new();
    let mut seen_ids = HashSet::new();

    for raw in incoming_campaigns {
        let mut scrubbed = scrub_portable_value(raw, skipped_sensitive_count);
        sanitize_campaign_references(&mut scrubbed);
        let Ok(mut camp) = serde_json::from_value::<EvolutionCampaign>(scrubbed) else {
            warnings.push("Skipped malformed campaign entry in portable config snapshot.".into());
            continue;
        };
        if camp.id.trim().is_empty()
            || camp.name.trim().is_empty()
            || camp.agent_id.trim().is_empty()
        {
            warnings.push("Skipped campaign missing id, name, or agentId.".into());
            continue;
        }
        if !seen_ids.insert(camp.id.clone()) {
            warnings.push(format!(
                "Skipped duplicate campaign id '{}' in portable config snapshot.",
                camp.id
            ));
            continue;
        }

        if let Some(prev) = existing_map.get(&camp.id) {
            counts.campaigns_updated += 1;
            camp.status = prev.status.clone();
            camp.pause_reason = prev.pause_reason.clone();
            camp.current_focus_id = prev.current_focus_id.clone();
            camp.current_stage = prev.current_stage.clone();
            camp.current_slice_id = prev.current_slice_id.clone();
            camp.consecutive_failures = prev.consecutive_failures;
            camp.quota_snapshot = prev.quota_snapshot.clone();
        } else {
            counts.campaigns_added += 1;
            // Never auto-fire newly imported campaigns on a target node.
            camp.status = "paused".to_string();
            camp.current_stage = "idle".to_string();
            camp.current_slice_id = None;
            if camp
                .pause_reason
                .as_deref()
                .is_none_or(|r| r.trim().is_empty() || is_system_pause_reason(r))
            {
                camp.pause_reason = Some(
                    "Paused on config sync import — review workspace and resume manually."
                        .to_string(),
                );
            }
        }
        to_upsert.push(camp);
    }

    if !dry_run {
        let changed = !to_upsert.is_empty() || replace_mode;
        {
            let conn = db_connection()
                .lock()
                .map_err(|_| "DB lock poisoned".to_string())?;
            if replace_mode {
                for old in &existing_list {
                    if !seen_ids.contains(&old.id) {
                        delete_campaign_in_conn(&conn, &old.id)?;
                    }
                }
            }
            for camp in &to_upsert {
                upsert_campaign_in_conn(&conn, camp)?;
            }
        }
        if changed {
            emit_campaigns_changed("");
        }
    }
    Ok(())
}

fn apply_preferences_section(
    raw_preferences: &Value,
    dry_run: bool,
    counts: &mut ConfigSyncCounts,
    skipped_sensitive_count: &mut usize,
    warnings: &mut Vec<String>,
) {
    let scrubbed = scrub_portable_value(raw_preferences, skipped_sensitive_count);
    let Some(obj) = scrubbed.as_object() else {
        if !raw_preferences.is_null() {
            warnings.push("Ignored non-object preferences payload in config snapshot.".into());
        }
        return;
    };

    if let Some(raw_locale) = obj.get("locale").and_then(Value::as_str) {
        match normalize_app_locale(raw_locale) {
            Ok(norm) => {
                if current_app_locale() != norm {
                    if !dry_run {
                        if let Ok(applied_locale) = set_app_locale(norm, "remote_config_sync") {
                            #[cfg(not(test))]
                            if let Some(app) = crate::get_app_handle() {
                                use tauri::Emitter;
                                let _ = app.emit(
                                    "remote:locale-changed",
                                    json!({ "locale": applied_locale }),
                                );
                            }
                            let _ = applied_locale;
                        }
                    }
                    counts.preferences_updated += 1;
                }
            }
            Err(err) => warnings.push(format!("Ignored unsupported locale in preferences: {err}")),
        }
    }

    if let Some(sub_val) = obj.get("subagentSettings").filter(|v| !v.is_null()) {
        match serde_json::from_value::<SubagentSettings>(sub_val.clone())
            .map_err(|e| e.to_string())
            .and_then(normalize_settings)
        {
            Ok(normalized) => {
                let current = load_portable_subagent_settings();
                if normalized != current {
                    if !dry_run {
                        if let Err(err) = save_portable_subagent_settings(normalized) {
                            warnings.push(format!("Failed saving subagentSettings: {err}"));
                            return;
                        }
                    }
                    counts.preferences_updated += 1;
                }
            }
            Err(err) => warnings.push(format!(
                "Ignored invalid subagentSettings in preferences: {err}"
            )),
        }
    }
}

/// Validates, defensively scrubs, and applies (or dry-run previews) a portable config
/// snapshot onto the local node in `"merge"` or `"replace"` mode.
pub fn apply_portable_config_snapshot(
    snapshot: &PortableConfigSnapshot,
    mode: &str,
    dry_run: bool,
) -> Result<ConfigSyncApplyResult, String> {
    if snapshot.schema_version != PORTABLE_CONFIG_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported portable config schemaVersion '{}'. Expected {}.",
            snapshot.schema_version, PORTABLE_CONFIG_SCHEMA_VERSION
        ));
    }
    let mode_norm = mode.trim().to_ascii_lowercase();
    if mode_norm != "merge" && mode_norm != "replace" {
        return Err(format!(
            "Unsupported config sync mode '{mode}'. Expected 'merge' or 'replace'."
        ));
    }
    let replace_mode = mode_norm == "replace";

    let mut counts = ConfigSyncCounts::default();
    let mut skipped_sensitive_count = 0usize;
    let mut warnings = Vec::new();

    apply_agents_section(
        &snapshot.agents,
        replace_mode,
        dry_run,
        &mut counts,
        &mut skipped_sensitive_count,
        &mut warnings,
    )?;
    apply_playbooks_section(
        &snapshot.playbooks,
        replace_mode,
        dry_run,
        &mut counts,
        &mut skipped_sensitive_count,
        &mut warnings,
    )?;
    apply_campaigns_section(
        &snapshot.campaigns,
        replace_mode,
        dry_run,
        &mut counts,
        &mut skipped_sensitive_count,
        &mut warnings,
    )?;
    apply_preferences_section(
        &snapshot.preferences,
        dry_run,
        &mut counts,
        &mut skipped_sensitive_count,
        &mut warnings,
    );

    Ok(ConfigSyncApplyResult {
        applied: !dry_run,
        dry_run,
        counts,
        skipped_sensitive_count,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_campaigns::{CampaignQuotaPolicy, FocusCharter, FocusReference};
    use crate::agent_playbooks::PlaybookStage;
    use std::sync::{Mutex, OnceLock};
    use uuid::Uuid;

    fn test_sync_lock() -> &'static Mutex<()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
    }

    struct GlobalSyncCleanup {
        agent_ids: Vec<String>,
        playbook_ids: Vec<String>,
        campaign_ids: Vec<String>,
        prev_locale: String,
    }

    impl Drop for GlobalSyncCleanup {
        fn drop(&mut self) {
            if !self.agent_ids.is_empty() {
                if let Ok(mut guard) = crate::persist::agents().lock() {
                    guard.retain(|a| !self.agent_ids.contains(&a.id));
                }
                crate::persist::persist();
            }
            if !self.playbook_ids.is_empty() {
                let dir = app_data_dir();
                let mut pbs = load_playbooks_at(&dir);
                pbs.retain(|p| !self.playbook_ids.contains(&p.id));
                let _ = save_playbooks_at(&dir, &pbs);
            }
            if !self.campaign_ids.is_empty() {
                if let Ok(conn) = db_connection().lock() {
                    for cid in &self.campaign_ids {
                        let _ = delete_campaign_in_conn(&conn, cid);
                    }
                }
            }
            let _ = set_app_locale(&self.prev_locale, "test_cleanup");
        }
    }

    #[test]
    fn scrub_strips_secrets_and_os_paths() {
        let raw = json!({
            "id": "agent-1",
            "name": "Builder",
            "apiKey": "sk-secret-key-999",
            "api-key": "hyphen-api-key-123",
            "private-key": "pem-private-key-456",
            "x-custom-api-key": "custom-hyphen-key-789",
            "deviceToken": "dev-tok-123",
            "refresh_token": "ref-123",
            "activeThreadId": "thread-9",
            "authorizedRoots": ["C:\\Users\\PC\\repo", "/home/kite/repo"],
            "workspacePath": "C:\\Users\\PC\\workspace",
            "cwd": "/home/kite/project",
            "placeDisplayNames": ["Kite", "C:\\Users\\PC\\Desktop\\kite", "/Users/alice/app"],
            "brief": "Read C:\\Users\\PC\\secret.txt, \\\\fileserver\\corp\\secrets.env and /home/kite/.env with sk-live-abc",
            "notes": "Use refresh_token=rt_live_999, oauth_token: oa_sec_777, and token=tok_plain_555",
            "nested": {
                "repo_root": "/root/secret-repo",
                "safeFlag": true
            }
        });

        let mut skipped = 0usize;
        let scrubbed = scrub_portable_value(&raw, &mut skipped);
        let serialized = scrubbed.to_string();

        assert!(skipped >= 13, "expected >= 13 scrubbed items, got {skipped}");
        assert!(!serialized.contains("sk-secret-key-999"));
        assert!(!serialized.contains("hyphen-api-key-123"));
        assert!(!serialized.contains("pem-private-key-456"));
        assert!(!serialized.contains("custom-hyphen-key-789"));
        assert!(!serialized.contains("sk-live-abc"));
        assert!(!serialized.contains("dev-tok-123"));
        assert!(!serialized.contains("ref-123"));
        assert!(!serialized.contains("rt_live_999"));
        assert!(!serialized.contains("oa_sec_777"));
        assert!(!serialized.contains("tok_plain_555"));
        assert!(!serialized.contains("fileserver"));
        assert!(!serialized.contains("thread-9"));
        assert!(!serialized.contains("authorizedRoots"));
        assert!(!serialized.contains("workspacePath"));
        assert!(!serialized.contains("cwd"));
        assert!(!serialized.contains("repo_root"));
        assert!(!serialized.contains("C:\\Users"));
        assert!(!serialized.contains("/home/kite"));
        assert!(!serialized.contains("/Users/alice"));
        assert_eq!(scrubbed["id"], "agent-1");
        assert_eq!(scrubbed["placeDisplayNames"], json!(["Kite"]));
        assert_eq!(scrubbed["nested"]["safeFlag"], json!(true));
    }

    #[test]
    fn validates_schema_version_and_mode() {
        let mut snap = PortableConfigSnapshot {
            schema_version: 2,
            exported_at_unix_ms: 1,
            source_host_name: "host-a".into(),
            agents: vec![],
            playbooks: vec![],
            campaigns: vec![],
            preferences: json!({}),
        };
        let bad_ver = apply_portable_config_snapshot(&snap, "merge", true).unwrap_err();
        assert!(bad_ver.contains("schemaVersion"));

        snap.schema_version = 1;
        let bad_mode = apply_portable_config_snapshot(&snap, "overwrite", true).unwrap_err();
        assert!(bad_mode.contains("Unsupported config sync mode"));
    }

    #[test]
    fn dry_run_apply_idempotency_and_safety_guards() {
        let _guard = test_sync_lock().lock().unwrap_or_else(|e| e.into_inner());
        let existing_agent_id = Uuid::new_v4().to_string();
        let new_agent_id = Uuid::new_v4().to_string();
        let playbook_id = format!("pb-{}", Uuid::new_v4());
        let campaign_id = format!("camp-{}", Uuid::new_v4());
        let prev_locale = current_app_locale();

        let cleanup = GlobalSyncCleanup {
            agent_ids: vec![existing_agent_id.clone(), new_agent_id.clone()],
            playbook_ids: vec![playbook_id.clone()],
            campaign_ids: vec![campaign_id.clone()],
            prev_locale: prev_locale.clone(),
        };

        // Seed an existing local agent with a machine-local authorized root in place_display_names
        let local_root_win = "C:\\Users\\Builder\\repos\\kite".to_string();
        {
            let mut agents = crate::persist::agents().lock().unwrap();
            agents.push(AgentProfile {
                id: existing_agent_id.clone(),
                name: "Local Architect".into(),
                engine: "codex".into(),
                purpose: "Old purpose".into(),
                brief: "Old purpose".into(),
                avatar: None,
                created_at_unix_ms: 1000,
                pinned: false,
                order: 99,
                memory_budget: Some(2200),
                reflection_mode: Some("ask".into()),
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: Some("fullAccess".into()),
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![local_root_win.clone(), "Workspace A".into()],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
            });
        }
        crate::persist::persist();

        let pb = PlaybookDefinition {
            id: playbook_id.clone(),
            name: "Portable Verification".into(),
            description: "Verify build and tests".into(),
            stages: vec![PlaybookStage {
                stage_id: "s1".into(),
                title: "Check".into(),
                agent_profile_id: existing_agent_id.clone(),
                prompt_template: "Run checks".into(),
                depends_on: vec![],
                workspace_mode: "inherit".into(),
                handoff_keys: vec![],
            }],
            created_at_unix_ms: 1000,
            updated_at_unix_ms: 1000,
        };

        let camp = EvolutionCampaign {
            id: campaign_id.clone(),
            name: "Nightly Sync".into(),
            goal: None,
            agent_id: new_agent_id.clone(),
            workspace_id: None,
            execution_mode: "autonomous".into(),
            debate_mode: "solo".into(),
            require_visual_pair: false,
            dry_run: false,
            max_refinement_passes: 2,
            status: "running".into(),
            pause_reason: None,
            current_focus_id: None,
            current_stage: "building".into(),
            current_slice_id: Some("slice-1".into()),
            consecutive_failures: 0,
            quota_policy: CampaignQuotaPolicy::default(),
            quota_snapshot: None,
            focuses: vec![FocusCharter {
                id: "focus-1".into(),
                title: "Stability".into(),
                goal: "Keep tests green".into(),
                scope_paths: vec!["src-tauri".into()],
                odd_filters: vec![],
                target_slices_min: 1,
                target_slices_max: 2,
                forbidden_zones: vec![],
                priority: 1,
                status: "queued".into(),
                completed_slices: 0,
                execution_mode: None,
                references: vec![
                    FocusReference {
                        label: "Local Secret Note".into(),
                        url_or_path: "/home/kite/local-secret.md".into(),
                        notes: "".into(),
                    },
                    FocusReference {
                        label: "Repo Spec".into(),
                        url_or_path: "odd/tasks/example.md".into(),
                        notes: "".into(),
                    },
                ],
            }],
            taste_rejections: vec![],
            created_at_unix_ms: 1000,
            updated_at_unix_ms: 2000,
        };

        let target_locale = if prev_locale == "es" { "en" } else { "es" };
        let snapshot = PortableConfigSnapshot {
            schema_version: 1,
            exported_at_unix_ms: 5000,
            source_host_name: "remote-vps".into(),
            agents: vec![
                json!({
                    "id": existing_agent_id,
                    "name": "Synced Architect",
                    "engine": "codex",
                    "purpose": "Updated portable purpose",
                    "placeDisplayNames": ["Shared Place", "/home/vps/secret-path"],
                    "apiKey": "sk-must-be-scrubbed",
                    "authorizedRoots": ["C:\\should\\not\\apply"]
                }),
                json!({
                    "id": new_agent_id,
                    "name": "Remote Sentinel",
                    "engine": "claude-code",
                    "purpose": "Security auditor",
                    "soul": "# Sentinel Soul\nReview every diff carefully."
                }),
            ],
            playbooks: vec![serde_json::to_value(&pb).unwrap()],
            campaigns: vec![serde_json::to_value(&camp).unwrap()],
            preferences: json!({
                "locale": target_locale,
                "token": "should-be-scrubbed"
            }),
        };

        // 1. Dry-run must compute exact counts without mutating state
        let dry = apply_portable_config_snapshot(&snapshot, "merge", true).unwrap();
        assert!(!dry.applied);
        assert!(dry.dry_run);
        assert_eq!(dry.counts.agents_added, 1);
        assert_eq!(dry.counts.agents_updated, 1);
        assert_eq!(dry.counts.playbooks_added, 1);
        assert_eq!(dry.counts.campaigns_added, 1);
        assert_eq!(dry.counts.preferences_updated, 1);
        assert!(dry.skipped_sensitive_count >= 4);
        assert_eq!(current_app_locale(), prev_locale);
        assert!(crate::persist::find_agent_by_id(&new_agent_id).is_none());

        // 2. Real apply must persist and match dry-run counts
        let applied = apply_portable_config_snapshot(&snapshot, "merge", false).unwrap();
        assert!(applied.applied);
        assert!(!applied.dry_run);
        assert_eq!(applied.counts, dry.counts);
        assert_eq!(current_app_locale(), target_locale);

        // Verify local authorized root preserved on existing agent
        let updated_existing = crate::persist::find_agent_by_id(&existing_agent_id).unwrap();
        assert_eq!(updated_existing.name, "Synced Architect");
        assert!(updated_existing
            .place_display_names
            .contains(&local_root_win));
        assert!(updated_existing
            .place_display_names
            .contains(&"Shared Place".to_string()));
        assert!(!updated_existing
            .place_display_names
            .contains(&"/home/vps/secret-path".to_string()));

        // Verify SOUL.md written for new agent
        let soul_res = load_agent_soul_at(&agents_root(), &new_agent_id).unwrap();
        assert!(soul_res["soul"].as_str().unwrap().contains("Sentinel Soul"));

        // Verify newly imported campaign is forced to paused and local path ref stripped
        let stored_camp = {
            let conn = db_connection().lock().unwrap();
            crate::agent_campaigns::get_campaign_in_conn(&conn, &campaign_id)
                .unwrap()
                .unwrap()
        };
        assert_eq!(stored_camp.status, "paused");
        assert_eq!(stored_camp.current_stage, "idle");
        assert_eq!(stored_camp.focuses[0].references.len(), 1);
        assert_eq!(
            stored_camp.focuses[0].references[0].url_or_path,
            "odd/tasks/example.md"
        );

        // 3. Idempotent re-apply must update without duplicating
        let second = apply_portable_config_snapshot(&snapshot, "merge", false).unwrap();
        assert_eq!(second.counts.agents_added, 0);
        assert_eq!(second.counts.agents_updated, 2);
        assert_eq!(second.counts.playbooks_added, 0);
        assert_eq!(second.counts.playbooks_updated, 1);
        assert_eq!(second.counts.campaigns_added, 0);
        assert_eq!(second.counts.campaigns_updated, 1);
        assert_eq!(second.counts.preferences_updated, 0);

        // 4. Exported snapshot must contain zero secrets or OS paths
        let exported = export_portable_config_snapshot().unwrap();
        assert_eq!(exported.schema_version, 1);
        let exported_json = serde_json::to_string(&exported).unwrap();
        assert!(!exported_json.contains("Builder\\repos"));
        assert!(!exported_json.contains("sk-must-be-scrubbed"));
        assert!(!exported_json.contains("/home/kite/local-secret.md"));

        // Ensure cleanup runs cleanly while holding lock
        drop(cleanup);
    }
}
