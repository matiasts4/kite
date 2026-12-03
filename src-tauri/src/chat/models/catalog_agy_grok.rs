use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::chat::normalize::catalog_cache_key;
use crate::chat::utils::{binary_exists, resolve_bin};
use super::*;

pub const AGY_ORCHESTRATOR_PLANNERS: [&str; 4] = [
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-4-argon",
    "claude-opus-5-5",
];

pub const AGY_ORCHESTRATOR_EXECUTORS: [&str; 3] = [
    "gemini-4-hydrogen",
    "gemini-4-neon",
    "claude-sonnet-5-5",
];

pub const AGY_DEFAULT_PLANNER_MODEL: &str = "gemini-4-neon";
pub const AGY_DEFAULT_PLANNER_EFFORT: &str = "xhigh";
pub const AGY_DEFAULT_EXECUTOR_MODEL: &str = "gemini-4-hydrogen";
pub const AGY_DEFAULT_EXECUTOR_EFFORT: &str = "xhigh";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorRoleSelection {
    pub model_id: String,
    pub effort: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorSelection {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub planner: Option<OrchestratorRoleSelection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executor: Option<OrchestratorRoleSelection>,
}

const STATIC_AGY_ROLE_NAMES: [(&str, &str); 6] = [
    ("gemini-4-neon", "Gemini 4 Neon"),
    ("gemini-4-carbon", "Gemini 4 Carbon"),
    ("gemini-4-argon", "Gemini 4 Argon"),
    ("gemini-4-hydrogen", "Gemini 4 Hydrogen"),
    ("claude-opus-5-5", "Claude Opus 5.5"),
    ("claude-sonnet-5-5", "Claude Sonnet 5.5"),
];

pub fn fetch_antigravity_models_dynamic() -> Vec<Value> {
    query_agy_models_cli().unwrap_or_default()
}

/// Returns true for Antigravity orchestrator model IDs (`gemini-pro-orchestrator*`).
pub fn is_antigravity_orchestrator_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    !lower.is_empty() && lower.contains("orchestrator")
}

/// Returns true for Antigravity model IDs known not to accept `--effort` / `thought_level`.
pub fn is_antigravity_non_effort_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    is_antigravity_orchestrator_model(&lower)
        || matches!(lower.as_str(), "gpt-oss-120b" | "gpt-oss-120b-medium")
}

fn normalize_agy_orchestrator_tier(effort: &str) -> Option<&'static str> {
    match effort.trim().to_ascii_lowercase().as_str() {
        "minimal" | "min" => Some("minimal"),
        "low" => Some("low"),
        "medium" | "med" => Some("medium"),
        "high" => Some("high"),
        "xhigh" | "x-high" | "extra-high" | "extra_high" | "very-high" | "very high" | "extra high" | "extra" => {
            Some("xhigh")
        }
        "max" | "maximum" => Some("max"),
        "ultra" => Some("ultra"),
        _ => None,
    }
}

fn format_agy_orchestrator_tier(effort: &str) -> &'static str {
    match normalize_agy_orchestrator_tier(effort).unwrap_or("medium") {
        "minimal" => "Minimal",
        "low" => "Low",
        "medium" => "Medium",
        "high" => "High",
        "xhigh" => "XHigh",
        "max" => "Max",
        "ultra" => "Ultra",
        _ => "Medium",
    }
}

fn static_agy_role_display_name(model_id: &str) -> Option<&'static str> {
    STATIC_AGY_ROLE_NAMES
        .iter()
        .find(|(id, _)| id.eq_ignore_ascii_case(model_id.trim()))
        .map(|(_, name)| *name)
}

fn catalog_model_entry<'a>(models: &'a [Value], candidate: &str) -> Option<&'a Value> {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return None;
    }
    models.iter().find(|entry| {
        let id_match = entry
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|id| id.eq_ignore_ascii_case(trimmed));
        let name_match = entry
            .get("name")
            .and_then(Value::as_str)
            .is_some_and(|name| name.eq_ignore_ascii_case(trimmed));
        id_match || name_match
    })
}

fn catalog_effort_levels(entry: &Value) -> Vec<String> {
    entry
        .get("effortLevels")
        .and_then(Value::as_array)
        .map(|levels| {
            levels
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn reconcile_role_effort(model_id: &str, requested_effort: &str, models: &[Value]) -> String {
    let normalized = normalize_agy_orchestrator_tier(requested_effort)
        .unwrap_or("medium")
        .to_string();
    if let Some(entry) = catalog_model_entry(models, model_id) {
        let allowed = catalog_effort_levels(entry);
        if !allowed.is_empty() {
            if let Some(clamped) = clamp_effort_to_levels(&normalized, &allowed) {
                return clamped;
            }
        }
    }
    normalized
}

fn resolve_agy_role_display_name(model_id: &str, models: &[Value]) -> String {
    if let Some(name) = catalog_model_entry(models, model_id)
        .and_then(|entry| entry.get("name").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return name.to_string();
    }
    static_agy_role_display_name(model_id)
        .map(str::to_string)
        .unwrap_or_else(|| model_id.trim().to_string())
}

/// Formats `(model_id, effort)` into the string grammar consumed by `agy`
/// settings/CLI (`"<Model Name> (<Tier>)"`, e.g. `"Gemini 4 Neon (XHigh)"`).
pub fn format_agy_orchestrator_role(
    model_id: &str,
    effort: &str,
    models: &[Value],
) -> Option<String> {
    let trimmed_id = model_id.trim();
    if trimmed_id.is_empty() {
        return None;
    }
    let resolved_id = catalog_model_entry(models, trimmed_id)
        .and_then(|entry| entry.get("id").and_then(Value::as_str))
        .unwrap_or(trimmed_id);
    let reconciled_effort = reconcile_role_effort(resolved_id, effort, models);
    let display = resolve_agy_role_display_name(resolved_id, models);
    let tier = format_agy_orchestrator_tier(&reconciled_effort);
    Some(format!("{display} ({tier})"))
}

/// Parses either `"<Model Name> (<Tier>)"` or `"<model-id>-<tier>"` into
/// canonical `OrchestratorRoleSelection`.
pub fn parse_agy_orchestrator_role(raw: &str, models: &[Value]) -> Option<OrchestratorRoleSelection> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let (base_raw, tier_raw): (&str, Option<&str>) = if trimmed.ends_with(')') {
        if let Some(open) = trimmed.rfind('(') {
            let inner = trimmed[open + 1..trimmed.len() - 1].trim();
            if normalize_agy_orchestrator_tier(inner).is_some() {
                (trimmed[..open].trim(), Some(inner))
            } else {
                (trimmed, None)
            }
        } else {
            (trimmed, None)
        }
    } else if let Some((prefix, suffix)) = trimmed.rsplit_once('-') {
        if !prefix.is_empty() && normalize_agy_orchestrator_tier(suffix).is_some() {
            (prefix.trim(), Some(suffix))
        } else {
            (trimmed, None)
        }
    } else {
        (trimmed, None)
    };

    let matched_id = catalog_model_entry(models, base_raw)
        .and_then(|entry| entry.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .or_else(|| {
            STATIC_AGY_ROLE_NAMES
                .iter()
                .find(|(id, name)| {
                    id.eq_ignore_ascii_case(base_raw) || name.eq_ignore_ascii_case(base_raw)
                })
                .map(|(id, _)| (*id).to_string())
        })?;

    let default_effort = catalog_model_entry(models, &matched_id)
        .and_then(|entry| entry.get("defaultEffort").and_then(Value::as_str))
        .unwrap_or("medium");
    let effort = reconcile_role_effort(&matched_id, tier_raw.unwrap_or(default_effort), models);
    Some(OrchestratorRoleSelection {
        model_id: matched_id,
        effort,
    })
}

fn sanitize_orchestrator_role_value(
    raw: &Value,
    allowed_ids: &[&str],
    models: &[Value],
) -> Option<OrchestratorRoleSelection> {
    let parsed = match raw {
        Value::String(s) => parse_agy_orchestrator_role(s, models)?,
        Value::Object(map) => {
            let model_raw = map
                .get("modelId")
                .or_else(|| map.get("model_id"))
                .or_else(|| map.get("model"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let effort_raw = map
                .get("effort")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("medium");
            parse_agy_orchestrator_role(model_raw, models)
                .map(|base| {
                    let effort = reconcile_role_effort(&base.model_id, effort_raw, models);
                    OrchestratorRoleSelection {
                        model_id: base.model_id,
                        effort,
                    }
                })?
        }
        _ => return None,
    };

    let canon_id = allowed_ids
        .iter()
        .find(|allowed| allowed.eq_ignore_ascii_case(&parsed.model_id))?;
    let effort = reconcile_role_effort(canon_id, &parsed.effort, models);
    Some(OrchestratorRoleSelection {
        model_id: (*canon_id).to_string(),
        effort,
    })
}

pub fn sanitize_orchestrator_selection(
    raw: &Value,
    models: &[Value],
) -> Option<OrchestratorSelection> {
    let obj = raw.as_object()?;
    let planner = obj
        .get("planner")
        .filter(|v| !v.is_null())
        .and_then(|v| sanitize_orchestrator_role_value(v, &AGY_ORCHESTRATOR_PLANNERS, models));
    let executor = obj
        .get("executor")
        .filter(|v| !v.is_null())
        .and_then(|v| sanitize_orchestrator_role_value(v, &AGY_ORCHESTRATOR_EXECUTORS, models));
    if planner.is_none() && executor.is_none() {
        None
    } else {
        Some(OrchestratorSelection { planner, executor })
    }
}

pub fn extract_orchestrator_selection(thread: &Value) -> Option<OrchestratorSelection> {
    let raw = thread.get("orchestrator")?;
    sanitize_orchestrator_selection(raw, &[])
}

pub fn sanitize_orchestrator_patch_with_existing(
    patch_val: &Value,
    existing: Option<&Value>,
    models: &[Value],
) -> Value {
    if patch_val.is_null() {
        return Value::Null;
    }
    let Some(obj) = patch_val.as_object() else {
        return existing.cloned().unwrap_or(Value::Null);
    };
    let prev = existing.and_then(|v| sanitize_orchestrator_selection(v, models));
    let planner = match obj.get("planner") {
        Some(v) if v.is_null() => None,
        Some(v) => sanitize_orchestrator_role_value(v, &AGY_ORCHESTRATOR_PLANNERS, models),
        None => prev.as_ref().and_then(|s| s.planner.clone()),
    };
    let executor = match obj.get("executor") {
        Some(v) if v.is_null() => None,
        Some(v) => sanitize_orchestrator_role_value(v, &AGY_ORCHESTRATOR_EXECUTORS, models),
        None => prev.as_ref().and_then(|s| s.executor.clone()),
    };
    if planner.is_none() && executor.is_none() {
        Value::Null
    } else {
        serde_json::to_value(OrchestratorSelection { planner, executor }).unwrap_or(Value::Null)
    }
}

pub fn default_orchestrator_selection(models: &[Value]) -> OrchestratorSelection {
    OrchestratorSelection {
        planner: Some(OrchestratorRoleSelection {
            model_id: AGY_DEFAULT_PLANNER_MODEL.to_string(),
            effort: reconcile_role_effort(
                AGY_DEFAULT_PLANNER_MODEL,
                AGY_DEFAULT_PLANNER_EFFORT,
                models,
            ),
        }),
        executor: Some(OrchestratorRoleSelection {
            model_id: AGY_DEFAULT_EXECUTOR_MODEL.to_string(),
            effort: reconcile_role_effort(
                AGY_DEFAULT_EXECUTOR_MODEL,
                AGY_DEFAULT_EXECUTOR_EFFORT,
                models,
            ),
        }),
    }
}

pub fn merge_orchestrator_selection(
    primary: Option<&OrchestratorSelection>,
    fallback: &OrchestratorSelection,
) -> OrchestratorSelection {
    OrchestratorSelection {
        planner: primary
            .and_then(|sel| sel.planner.clone())
            .or_else(|| fallback.planner.clone()),
        executor: primary
            .and_then(|sel| sel.executor.clone())
            .or_else(|| fallback.executor.clone()),
    }
}

pub fn read_agy_orchestrator_settings_at(path: &Path, models: &[Value]) -> OrchestratorSelection {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return OrchestratorSelection::default();
    };
    let clean = raw.trim_start_matches('\u{FEFF}');
    let Ok(parsed) = serde_json::from_str::<Value>(clean) else {
        return OrchestratorSelection::default();
    };
    let Some(orch) = parsed.get("orchestrator") else {
        return OrchestratorSelection::default();
    };
    sanitize_orchestrator_selection(orch, models).unwrap_or_default()
}

pub fn agy_cli_settings_path() -> std::path::PathBuf {
    crate::quota::utils::user_home_dir()
        .join(".gemini")
        .join("antigravity-cli")
        .join("settings.json")
}

pub fn read_agy_orchestrator_settings(models: &[Value]) -> OrchestratorSelection {
    read_agy_orchestrator_settings_at(&agy_cli_settings_path(), models)
}

pub fn resolve_effective_antigravity_orchestrator(
    thread_selection: Option<&OrchestratorSelection>,
    models: &[Value],
) -> OrchestratorSelection {
    let defaults = default_orchestrator_selection(models);
    let from_settings = if cfg!(test) {
        OrchestratorSelection::default()
    } else {
        read_agy_orchestrator_settings(models)
    };
    let base = merge_orchestrator_selection(Some(&from_settings), &defaults);
    let merged = merge_orchestrator_selection(thread_selection, &base);
    let mut reconciled = OrchestratorSelection::default();
    if let Some(planner) = merged.planner {
        if let Some(clean) = sanitize_orchestrator_role_value(
            &json!({ "modelId": planner.model_id, "effort": planner.effort }),
            &AGY_ORCHESTRATOR_PLANNERS,
            models,
        ) {
            reconciled.planner = Some(clean);
        }
    }
    if let Some(executor) = merged.executor {
        if let Some(clean) = sanitize_orchestrator_role_value(
            &json!({ "modelId": executor.model_id, "effort": executor.effort }),
            &AGY_ORCHESTRATOR_EXECUTORS,
            models,
        ) {
            reconciled.executor = Some(clean);
        }
    }
    if reconciled.planner.is_none() {
        reconciled.planner = defaults.planner;
    }
    if reconciled.executor.is_none() {
        reconciled.executor = defaults.executor;
    }
    reconciled
}

pub fn build_agy_orchestrator_settings_json(
    selection: &OrchestratorSelection,
    models: &[Value],
) -> Option<String> {
    let mut inner = serde_json::Map::new();
    if let Some(ref planner) = selection.planner {
        if let Some(formatted) =
            format_agy_orchestrator_role(&planner.model_id, &planner.effort, models)
        {
            inner.insert("planner".to_string(), json!(formatted));
        }
    }
    if let Some(ref executor) = selection.executor {
        if let Some(formatted) =
            format_agy_orchestrator_role(&executor.model_id, &executor.effort, models)
        {
            inner.insert("executor".to_string(), json!(formatted));
        }
    }
    if inner.is_empty() {
        None
    } else {
        serde_json::to_string(&json!({ "orchestrator": Value::Object(inner) })).ok()
    }
}

fn filter_role_models(models: &[Value], allowlist: &[&str]) -> Vec<Value> {
    allowlist
        .iter()
        .filter_map(|id| {
            models
                .iter()
                .find(|entry| {
                    entry
                        .get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|m| m.eq_ignore_ascii_case(id))
                })
                .cloned()
        })
        .collect()
}

pub fn antigravity_orchestrator_config_with(
    models: &[Value],
    settings_selection: &OrchestratorSelection,
) -> Value {
    let planners = filter_role_models(models, &AGY_ORCHESTRATOR_PLANNERS);
    let executors = filter_role_models(models, &AGY_ORCHESTRATOR_EXECUTORS);
    let defaults = default_orchestrator_selection(models);
    let current = merge_orchestrator_selection(Some(settings_selection), &defaults);
    json!({
        "planners": planners,
        "executors": executors,
        "current": current,
        "defaults": defaults,
    })
}

pub fn antigravity_orchestrator_config(models: &[Value]) -> Value {
    let from_settings = if cfg!(test) {
        OrchestratorSelection::default()
    } else {
        read_agy_orchestrator_settings(models)
    };
    antigravity_orchestrator_config_with(models, &from_settings)
}

/// Sanitizes an Antigravity CLI `--effort` value against model support and the
/// `agy --effort` accepted grammar (`low|medium|high|xhigh|max`).
pub fn sanitize_antigravity_cli_effort(
    model: Option<&str>,
    effort: Option<&str>,
) -> Option<String> {
    let raw = effort.map(str::trim).filter(|s| !s.is_empty())?;
    if model.is_some_and(is_antigravity_non_effort_model) {
        return None;
    }
    match raw.to_ascii_lowercase().as_str() {
        "none" | "off" => None,
        "minimal" | "min" | "low" => Some("low".to_string()),
        "medium" | "med" => Some("medium".to_string()),
        "high" => Some("high".to_string()),
        "xhigh" | "x-high" | "extra-high" | "extra_high" | "very-high" | "extra" | "ultra" => {
            Some("xhigh".to_string())
        }
        "max" | "maximum" => Some("max".to_string()),
        _ => Some(raw.to_string()),
    }
}

pub fn parse_agy_models(raw: &str) -> Vec<Value> {
    struct ModelEntry {
        base_id: String,
        clean_name: String,
        description: &'static str,
        tiers: Vec<String>,
    }

    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, ModelEntry> = HashMap::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("Fetching")
            || trimmed.starts_with("Available")
            || trimmed.starts_with('-')
        {
            continue;
        }

        let (raw_id, raw_name) = if let Some(idx) = trimmed.find('\t') {
            (trimmed[..idx].trim(), trimmed[idx + 1..].trim())
        } else if let Some(idx) = trimmed.find("  ") {
            (trimmed[..idx].trim(), trimmed[idx..].trim())
        } else {
            (trimmed, trimmed)
        };

        if raw_id.is_empty() {
            continue;
        }

        let (base_id, effort_tier) = if let Some(stripped) = raw_id.strip_suffix("-high") {
            (stripped, Some("high"))
        } else if let Some(stripped) = raw_id.strip_suffix("-medium") {
            (stripped, Some("medium"))
        } else if let Some(stripped) = raw_id.strip_suffix("-low") {
            (stripped, Some("low"))
        } else if let Some(stripped) = raw_id.strip_suffix("-xhigh") {
            (stripped, Some("xhigh"))
        } else if let Some(stripped) = raw_id.strip_suffix("-max") {
            (stripped, Some("max"))
        } else if let Some(stripped) = raw_id.strip_suffix("-minimal") {
            (stripped, Some("minimal"))
        } else if let Some(stripped) = raw_id.strip_suffix("-ultra") {
            (stripped, Some("ultra"))
        } else {
            (raw_id, None)
        };

        let clean_name = raw_name
            .replace(" (High)", "")
            .replace(" (Medium)", "")
            .replace(" (Low)", "")
            .replace(" (XHigh)", "")
            .replace(" (X-High)", "")
            .replace(" (Max)", "")
            .replace(" (Minimal)", "")
            .replace(" (Ultra)", "")
            .replace(" (Adaptive)", "");

        let id_lower = base_id.to_lowercase();
        let description = if id_lower.contains("orchestrator") {
            "Multi-agent orchestration model (Google DeepMind)"
        } else if id_lower.contains("gemini-4") || id_lower.contains("argon") {
            "Frontier reasoning & agentic coding (Google DeepMind)"
        } else if id_lower.contains("flash") {
            "Ultra-fast, lightweight agentic execution (Google DeepMind)"
        } else if id_lower.contains("opus") {
            "Frontier reasoning for long-horizon agentic work (Anthropic)"
        } else if id_lower.contains("sonnet") {
            "Balanced high-speed coding & design (Anthropic)"
        } else if id_lower.contains("120b") {
            "Open-weights 120B parameter model hosted on Antigravity"
        } else {
            "Antigravity live model"
        };

        let entry = map.entry(base_id.to_string()).or_insert_with(|| {
            order.push(base_id.to_string());
            ModelEntry {
                base_id: base_id.to_string(),
                clean_name,
                description,
                tiers: Vec::new(),
            }
        });

        if let Some(tier) = effort_tier {
            if !entry.tiers.iter().any(|t| t == tier) {
                entry.tiers.push(tier.to_string());
            }
        }
    }

    let mut result = Vec::new();
    for id in order {
        if let Some(mut entry) = map.remove(&id) {
            sort_effort_levels(&mut entry.tiers);

            let supports_effort = entry.tiers.len() >= 2;
            let default_effort: Option<String> = if !supports_effort {
                None
            } else if entry.tiers.iter().any(|t| t == "medium") {
                Some("medium".to_string())
            } else {
                entry.tiers.first().cloned()
            };

            result.push(model_row(
                &entry.base_id,
                &entry.clean_name,
                entry.description,
                supports_effort,
                if supports_effort { Some(entry.tiers) } else { None },
                default_effort.as_deref(),
            ));
        }
    }

    result
}

pub fn query_agy_models_cli() -> Option<Vec<Value>> {
    let local_app_data = std::env::var("LOCALAPPDATA")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| crate::quota::utils::user_home_dir().join("AppData").join("Local"));
    let fallback_agy = local_app_data.join("agy").join("bin").join("agy.exe");
    let fallback_str = fallback_agy.to_string_lossy().into_owned();
    let program = resolve_bin("agy", &[fallback_str.as_str()])?;
    if std::env::var("AGY_CLI_DISABLE_AUTO_UPDATE").is_err() {
        std::env::set_var("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    }
    let out = crate::hidden_exec::run(&program, &["models"], Duration::from_secs(8)).ok()?;
    if !out.success() {
        return None;
    }
    let raw = out.stdout_lossy();
    let models = parse_agy_models(&raw);
    if models.is_empty() {
        None
    } else {
        Some(models)
    }
}

/// Codex has no model-list command wired here. The configured `model` key in
/// `config.toml` is one saved choice, not the catalog, so it is not expanded
/// into a menu.
pub fn fetch_codex_models_dynamic() -> Vec<Value> {
    Vec::new()
}

pub fn fetch_grok_models_dynamic() -> Vec<Value> {
    // The text `grok models` list is often empty on current CLIs
    // (`Default model: <id> (not in list below)` then no bullets). The
    // on-disk catalog is the account's live menu, so it is the first source.
    if let Some(raw) = read_grok_models_cache_raw() {
        let models = parse_grok_catalog_models(&raw);
        if !models.is_empty() {
            return models;
        }
    }
    if let Some(program) = resolve_bin("grok", &[]) {
        if let Ok(out) = crate::hidden_exec::run(&program, &["models"], Duration::from_secs(10)) {
            if out.success() {
                let mut models = parse_grok_models(&out.stdout_lossy());
                if !models.is_empty() {
                    if let Some(menus) = read_grok_effort_menus() {
                        apply_grok_effort_menus(&mut models, &menus);
                    }
                    return models;
                }
            }
        }
    }
    Vec::new()
}

pub(super) fn grok_models_cache_path() -> std::path::PathBuf {
    crate::quota::utils::user_home_dir()
        .join(".grok")
        .join("models_cache.json")
}

pub(super) fn read_grok_models_cache_raw() -> Option<String> {
    std::fs::read_to_string(grok_models_cache_path()).ok()
}

/// Reads the Grok CLI catalog (`~/.grok/models_cache.json`) that records each
/// model's `reasoning_efforts` menu. The text `grok models` list names ids
/// only. A missing file leaves those rows without levels.
pub(super) fn read_grok_effort_menus() -> Option<HashMap<String, GrokEffortMenu>> {
    let raw = read_grok_models_cache_raw()?;
    let menus = parse_grok_effort_menus(&raw);
    if menus.is_empty() {
        None
    } else {
        Some(menus)
    }
}

pub struct GrokEffortMenu {
    pub levels: Vec<String>,
    pub default_effort: Option<String>,
}

/// Parses the CLI catalog. A model is included only when it advertises at
/// least two reasoning levels. Fewer than two leaves the control disabled.
pub fn parse_grok_effort_menus(raw: &str) -> HashMap<String, GrokEffortMenu> {
    let mut menus = HashMap::new();
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return menus;
    };
    let Some(models) = value.get("models").and_then(|entry| entry.as_object()) else {
        return menus;
    };
    for (id, entry) in models {
        let info = entry.get("info").unwrap_or(entry);
        if info
            .get("supports_reasoning_effort")
            .and_then(|flag| flag.as_bool())
            != Some(true)
        {
            continue;
        }
        let mut levels: Vec<String> = info
            .get("reasoning_efforts")
            .and_then(|rows| rows.as_array())
            .map(|rows| {
                rows.iter()
                    .filter_map(|row| row.get("id").and_then(|value| value.as_str()))
                    .map(str::trim)
                    .filter(|level| !level.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        sort_effort_levels(&mut levels);
        levels.dedup();
        if levels.len() < 2 {
            continue;
        }
        let default_effort = info
            .get("reasoning_effort")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|level| levels.iter().any(|known| known == level))
            .map(str::to_string);
        menus.insert(
            id.clone(),
            GrokEffortMenu {
                levels,
                default_effort,
            },
        );
    }
    menus
}

pub fn apply_grok_effort_menus(models: &mut [Value], menus: &HashMap<String, GrokEffortMenu>) {
    for model in models.iter_mut() {
        let Some(id) = model.get("id").and_then(|value| value.as_str()) else {
            continue;
        };
        let Some(menu) = menus.get(id) else {
            continue;
        };
        model["supportsEffort"] = json!(true);
        model["effortLevels"] = json!(menu.levels);
        if let Some(default_effort) = &menu.default_effort {
            model["defaultEffort"] = json!(default_effort);
        }
    }
}

/// Parses the Grok CLI catalog into picker rows. Hidden models stay out.
/// Effort menus attach only when the catalog advertises at least two levels.
pub fn parse_grok_catalog_models(raw: &str) -> Vec<Value> {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(models) = value.get("models").and_then(|entry| entry.as_object()) else {
        return Vec::new();
    };
    let menus = parse_grok_effort_menus(raw);
    let mut rows = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (id, entry) in models {
        if !model_id_ok(id) || !seen.insert(id.clone()) {
            continue;
        }
        let info = entry.get("info").unwrap_or(entry);
        if info.get("hidden").and_then(|flag| flag.as_bool()) == Some(true) {
            continue;
        }
        let name = info
            .get("name")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(id);
        let description = info
            .get("description")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("Listed by the Grok CLI");
        let menu = menus.get(id);
        rows.push(model_row(
            id,
            name,
            description,
            menu.is_some(),
            menu.map(|entry| entry.levels.clone()),
            menu.and_then(|entry| entry.default_effort.as_deref()),
        ));
    }
    rows
}

/// Parses `grok models`: the default-model line, then a bulleted list under
/// `Available models:`. Current CLIs often print the default as
/// `(not in list below)` with an empty bullet list.
pub fn parse_grok_models(raw: &str) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    let mut models = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("Default model:") else {
            continue;
        };
        let id = rest.split_whitespace().next().unwrap_or("").trim();
        if id.is_empty() || !model_id_ok(id) || !seen.insert(id.to_string()) {
            break;
        }
        models.push(model_row(
            id,
            id,
            "Listed by the Grok CLI",
            false,
            None,
            None,
        ));
        break;
    }
    for line in raw.lines() {
        let trimmed = line.trim();
        let entry = trimmed
            .strip_prefix("* ")
            .or_else(|| trimmed.strip_prefix("- "));
        let Some(entry) = entry else {
            continue;
        };
        let id = entry.split_whitespace().next().unwrap_or("").trim();
        if id.is_empty() || !model_id_ok(id) || !seen.insert(id.to_string()) {
            continue;
        }
        models.push(model_row(
            id,
            id,
            "Listed by the Grok CLI",
            false,
            None,
            None,
        ));
    }
    models
}
