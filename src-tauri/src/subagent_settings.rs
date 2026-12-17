//! Persistent configuration for cross-provider subagent model stacks,
//! default lightweight delegation, explicit override policies, and role profiles.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::chat::models::canonical_thread_provider_id;
use crate::dispatch::address::is_alias_name;
use crate::dispatch::cli::{normalize_effort, normalize_workspace_mode};
use crate::dispatch::role::{
    format_role_markdown, load_role_from_path, roles_dir, workspace_agents_dir, RoleFile,
    RoleModelTier,
};
use crate::persist::{app_state_get, app_state_set_checked, roaming_app_dir};

pub const SUBAGENT_SETTINGS_KEY: &str = "subagentSettings";
pub const DEFAULT_GLOBAL_ACCESS_MODE: &str = "fullAccess";

pub fn normalize_access_mode(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "fullaccess" | "full_access" | "full-access" | "auto" | "bypasspermissions" => {
            Some("fullAccess")
        }
        "acceptedits" | "accept_edits" | "accept-edits" => Some("acceptEdits"),
        "readonly" | "read_only" | "read-only" | "plan" => Some("readOnly"),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum OverridePolicy {
    Allow,
    #[default]
    Ask,
    Strict,
}

impl OverridePolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            OverridePolicy::Allow => "allow",
            OverridePolicy::Ask => "ask",
            OverridePolicy::Strict => "strict",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentStackEntry {
    pub provider: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultDelegation {
    pub provider: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubagentSettings {
    #[serde(default)]
    pub stack: Vec<SubagentStackEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_delegation: Option<DefaultDelegation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_orchestrator: Option<DefaultDelegation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_delegation: Option<DefaultDelegation>,
    #[serde(default)]
    pub override_policy: OverridePolicy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_access_mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentRoleRecord {
    pub slug: String,
    pub scope: String,
    pub path: String,
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_node_id: Option<String>,
    pub body: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSubagentRoleInput {
    pub scope: String,
    pub slug: String,
    pub command: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub default_node_id: Option<String>,
    #[serde(default)]
    pub body: String,
}

fn canonical_provider_or_err(raw: &str) -> Result<String, String> {
    canonical_thread_provider_id(raw)
        .map(str::to_string)
        .ok_or_else(|| format!("Unknown thread provider `{}`.", raw.trim()))
}

fn clean_optional_effort(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    normalize_effort(val)
        .map(Some)
        .ok_or_else(|| format!("Invalid effort level `{val}`."))
}

/// Validates and canonicalizes a `SubagentSettings` payload, deduplicating stack
/// entries case-insensitively by `(provider, model)`.
pub fn normalize_settings(input: SubagentSettings) -> Result<SubagentSettings, String> {
    let mut stack: Vec<SubagentStackEntry> = Vec::with_capacity(input.stack.len());
    for entry in input.stack {
        let provider = canonical_provider_or_err(&entry.provider)?;
        let model = entry.model.trim().to_string();
        if model.is_empty() {
            return Err(format!("Stack entry for `{provider}` requires a non-empty model id."));
        }
        let effort = clean_optional_effort(entry.effort.as_deref())?;
        if let Some(existing) = stack
            .iter_mut()
            .find(|item| item.provider == provider && item.model.eq_ignore_ascii_case(&model))
        {
            existing.enabled = entry.enabled;
            if effort.is_some() {
                existing.effort = effort;
            }
            continue;
        }
        stack.push(SubagentStackEntry {
            provider,
            model,
            effort,
            enabled: entry.enabled,
        });
    }

    let default_delegation = if let Some(def) = input.default_delegation {
        let provider = canonical_provider_or_err(&def.provider)?;
        let model = def.model.trim().to_string();
        if model.is_empty() {
            return Err("Default delegation requires a non-empty model id.".to_string());
        }
        let effort = clean_optional_effort(def.effort.as_deref())?;
        if stack.is_empty() {
            stack.push(SubagentStackEntry {
                provider: provider.clone(),
                model: model.clone(),
                effort: effort.clone(),
                enabled: true,
            });
        } else {
            let in_enabled_stack = stack.iter().any(|entry| {
                entry.enabled
                    && entry.provider == provider
                    && entry.model.eq_ignore_ascii_case(&model)
            });
            if !in_enabled_stack {
                return Err(format!(
                    "Default delegation `{provider}/{model}` must match an enabled model in the curated Subagents stack."
                ));
            }
        }
        Some(DefaultDelegation {
            provider,
            model,
            effort,
        })
    } else {
        None
    };

    let default_orchestrator = if let Some(def) = input.default_orchestrator {
        let provider = canonical_provider_or_err(&def.provider)?;
        let model = def.model.trim().to_string();
        if model.is_empty() {
            return Err("Default orchestrator requires a non-empty model id.".to_string());
        }
        let effort = clean_optional_effort(def.effort.as_deref())?;
        Some(DefaultDelegation {
            provider,
            model,
            effort,
        })
    } else {
        None
    };

    let browser_delegation = if let Some(def) = input.browser_delegation {
        let provider = canonical_provider_or_err(&def.provider)?;
        let model = def.model.trim().to_string();
        if model.is_empty() {
            return Err("Browser delegation requires a non-empty model id.".to_string());
        }
        let effort = clean_optional_effort(def.effort.as_deref())?;
        Some(DefaultDelegation {
            provider,
            model,
            effort,
        })
    } else {
        None
    };

    let default_access_mode = match input
        .default_access_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(
            normalize_access_mode(raw)
                .ok_or_else(|| {
                    format!(
                        "Invalid default access mode `{raw}`. Expected `fullAccess`, `acceptEdits`, or `readOnly`."
                    )
                })?
                .to_string(),
        ),
        None => None,
    };

    Ok(SubagentSettings {
        stack,
        default_delegation,
        default_orchestrator,
        browser_delegation,
        override_policy: input.override_policy,
        default_access_mode,
    })
}

pub fn parse_subagent_settings_json(raw: &str) -> SubagentSettings {
    let Ok(mut parsed) = serde_json::from_str::<SubagentSettings>(raw) else {
        return SubagentSettings::default();
    };
    if parsed.default_access_mode.is_some() {
        parsed.default_access_mode = parsed
            .default_access_mode
            .as_deref()
            .and_then(normalize_access_mode)
            .map(str::to_string);
    }
    // Repair legacy persisted configs where selecting a Default lightweight model left
    // `stack: []` and `overridePolicy: "allow"`, which silently bypassed enforcement.
    if parsed.stack.is_empty()
        && parsed.default_delegation.is_some()
        && parsed.override_policy == OverridePolicy::Allow
    {
        parsed.override_policy = OverridePolicy::Ask;
    }
    if let Ok(normalized) = normalize_settings(parsed.clone()) {
        return normalized;
    }
    let mut without_browser = parsed.clone();
    without_browser.browser_delegation = None;
    if let Ok(normalized) = normalize_settings(without_browser) {
        return normalized;
    }
    let mut without_orchestrator = parsed.clone();
    without_orchestrator.default_orchestrator = None;
    if let Ok(normalized) = normalize_settings(without_orchestrator) {
        return normalized;
    }
    let mut without_delegation = parsed.clone();
    without_delegation.default_delegation = None;
    if let Ok(normalized) = normalize_settings(without_delegation) {
        return normalized;
    }
    let mut without_orch_and_browser = parsed.clone();
    without_orch_and_browser.default_orchestrator = None;
    without_orch_and_browser.browser_delegation = None;
    if let Ok(normalized) = normalize_settings(without_orch_and_browser) {
        return normalized;
    }
    let mut without_del_and_browser = parsed.clone();
    without_del_and_browser.default_delegation = None;
    without_del_and_browser.browser_delegation = None;
    if let Ok(normalized) = normalize_settings(without_del_and_browser) {
        return normalized;
    }
    parsed.default_delegation = None;
    parsed.default_orchestrator = None;
    parsed.browser_delegation = None;
    normalize_settings(parsed).unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn get_subagent_settings_from_db(conn: &rusqlite::Connection) -> SubagentSettings {
    conn.query_row(
        "SELECT value FROM app_state WHERE key = ?1",
        rusqlite::params![SUBAGENT_SETTINGS_KEY],
        |row| row.get::<_, String>(0),
    )
    .ok()
    .map(|raw| parse_subagent_settings_json(&raw))
    .unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn save_subagent_settings_in_db(
    conn: &rusqlite::Connection,
    input: SubagentSettings,
) -> Result<SubagentSettings, String> {
    let normalized = normalize_settings(input)?;
    let encoded = serde_json::to_string(&normalized)
        .map_err(|err| format!("Failed to serialize subagent settings: {err}"))?;
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![SUBAGENT_SETTINGS_KEY, encoded],
    )
    .map_err(|err| format!("Failed to save subagent settings: {err}"))?;
    Ok(normalized)
}

pub fn get_subagent_settings() -> SubagentSettings {
    if cfg!(test) {
        return SubagentSettings::default();
    }
    app_state_get(SUBAGENT_SETTINGS_KEY)
        .map(|raw| parse_subagent_settings_json(&raw))
        .unwrap_or_default()
}

pub fn load_subagent_settings() -> SubagentSettings {
    get_subagent_settings()
}

pub fn save_subagent_settings(input: SubagentSettings) -> Result<SubagentSettings, String> {
    let normalized = normalize_settings(input)?;
    let encoded = serde_json::to_string(&normalized).map_err(|err| format!("Failed to serialize subagent settings: {err}"))?;
    app_state_set_checked(SUBAGENT_SETTINGS_KEY, &encoded).map_err(|err| format!("Failed to save subagent settings: {err}"))?;
    if !cfg!(test) {
        let _ = std::thread::Builder::new().name("kite-install-dispatch-skill".into()).spawn(|| { let _ = crate::dispatch::cli::install_dispatch_skill(); });
    }
    Ok(normalized)
}

pub fn global_default_access_mode() -> String {
    get_subagent_settings()
        .effective_default_access_mode()
        .to_string()
}

pub fn resolve_default_delegation(
    settings: &SubagentSettings,
) -> Option<(String, String, Option<String>)> {
    if let Some(def) = settings.default_delegation.as_ref() {
        let allowed = settings.stack.is_empty()
            || settings.stack.iter().any(|entry| {
                entry.enabled
                    && entry.provider.eq_ignore_ascii_case(&def.provider)
                    && entry.model.eq_ignore_ascii_case(&def.model)
            });
        if allowed {
            return Some((def.provider.clone(), def.model.clone(), def.effort.clone()));
        }
    }
    settings
        .stack
        .iter()
        .find(|entry| entry.enabled)
        .map(|entry| {
            (
                entry.provider.clone(),
                entry.model.clone(),
                entry.effort.clone(),
            )
        })
}

impl SubagentSettings {
    /// Returns the effective global default access mode (`"fullAccess"`, `"acceptEdits"`, or `"readOnly"`).
    pub fn effective_default_access_mode(&self) -> &'static str {
        self.default_access_mode
            .as_deref()
            .and_then(normalize_access_mode)
            .unwrap_or(DEFAULT_GLOBAL_ACCESS_MODE)
    }

    /// Returns the configured default orchestrator for large threads, normalized if present.
    pub fn resolve_default_orchestrator(&self) -> Option<DefaultDelegation> {
        self.default_orchestrator.as_ref().and_then(|entry| {
            let provider = canonical_thread_provider_id(&entry.provider)
                .map(str::to_string)
                .unwrap_or_else(|| entry.provider.trim().to_string());
            let model = entry.model.trim().to_string();
            if provider.is_empty() || model.is_empty() {
                return None;
            }
            Some(DefaultDelegation {
                provider,
                model,
                effort: entry.effort.clone(),
            })
        })
    }

    /// Selects the configured economical browser model (`browser_delegation`) or the first
    /// enabled lightweight model (`flash` / `haiku` / `mini` / `lite` / `fast`) when
    /// delegating to `--role browser` without an explicit `--model`.
    pub fn resolve_browser_selection_defaults(
        &self,
        requested_provider: Option<&str>,
        requested_model: Option<&str>,
        requested_effort: Option<&str>,
    ) -> (Option<String>, Option<String>, Option<String>) {
        let explicit_model = requested_model
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"));
        if explicit_model.is_some() {
            return self.resolve_thread_selection_defaults(
                requested_provider,
                requested_model,
                requested_effort,
            );
        }

        let canon_prov = requested_provider
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
            .map(|raw| {
                canonical_thread_provider_id(raw)
                    .map(str::to_string)
                    .unwrap_or_else(|| raw.to_string())
            });
        let clean_effort = requested_effort
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
            .map(str::to_string);

        if let Some(bd) = self.browser_delegation.as_ref() {
            let bd_prov = canonical_thread_provider_id(&bd.provider)
                .map(str::to_string)
                .unwrap_or_else(|| bd.provider.trim().to_string());
            let bd_model = bd.model.trim().to_string();
            let provider_matches = canon_prov
                .as_deref()
                .map(|p| bd_prov.eq_ignore_ascii_case(p))
                .unwrap_or(true);
            if provider_matches && !bd_prov.is_empty() && !bd_model.is_empty() {
                return (
                    Some(bd_prov),
                    Some(bd_model),
                    clean_effort.or_else(|| bd.effort.clone()),
                );
            }
        }

        if let Some(def) = self.default_delegation.as_ref() {
            let def_prov = canonical_thread_provider_id(&def.provider)
                .map(str::to_string)
                .unwrap_or_else(|| def.provider.trim().to_string());
            let def_model = def.model.trim().to_string();
            let provider_matches = canon_prov
                .as_deref()
                .map(|p| def_prov.eq_ignore_ascii_case(p))
                .unwrap_or(true);
            let allowed = self.stack.is_empty()
                || self.stack.iter().any(|entry| {
                    entry.enabled
                        && entry.provider.eq_ignore_ascii_case(&def_prov)
                        && entry.model.eq_ignore_ascii_case(&def_model)
                });
            if provider_matches && allowed && is_lightweight_model_id(&def_model) {
                return (
                    Some(def_prov),
                    Some(def_model),
                    clean_effort.or_else(|| def.effort.clone()),
                );
            }
        }

        if let Some(light) = self.stack.iter().find(|entry| {
            entry.enabled
                && is_lightweight_model_id(&entry.model)
                && canon_prov
                    .as_deref()
                    .map(|p| entry.provider.eq_ignore_ascii_case(p))
                    .unwrap_or(true)
        }) {
            return (
                Some(light.provider.clone()),
                Some(light.model.clone()),
                clean_effort.or_else(|| light.effort.clone()),
            );
        }

        self.resolve_thread_selection_defaults(
            requested_provider,
            requested_model,
            requested_effort,
        )
    }

    /// Selects role-tiered provider, model, and reasoning effort defaults using the
    /// built-in specialist role catalog (`Browser`, `Lightweight`, or `Standard`) while
    /// preserving explicit user overrides.
    pub fn resolve_role_selection_defaults(
        &self,
        role: Option<&str>,
        requested_provider: Option<&str>,
        requested_model: Option<&str>,
        requested_effort: Option<&str>,
    ) -> (Option<String>, Option<String>, Option<String>) {
        let trimmed_role = role.map(str::trim).filter(|s| !s.is_empty());
        let builtin = trimmed_role.and_then(crate::dispatch::role::find_builtin_role);
        let is_browser_like = builtin.map(|b| b.model_tier) == Some(RoleModelTier::Browser)
            || trimmed_role.is_some_and(|r| {
                r.eq_ignore_ascii_case(crate::dispatch::role::BROWSER_ROLE_NAME)
                    || r.eq_ignore_ascii_case(crate::dispatch::role::ANDROID_ROLE_NAME)
            });
        let explicit_effort = requested_effort
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
            .map(str::to_string);

        if is_browser_like {
            let (p, m, e) = self.resolve_browser_selection_defaults(
                requested_provider,
                requested_model,
                requested_effort,
            );
            let fallback_effort = builtin.map(|b| b.default_effort).unwrap_or("low");
            let browser_configured_effort = self
                .browser_delegation
                .as_ref()
                .and_then(|bd| bd.effort.clone())
                .map(|eff| {
                    if matches!(eff.as_str(), "xhigh" | "max" | "ultra") {
                        "high".to_string()
                    } else {
                        eff
                    }
                });
            let final_effort = explicit_effort
                .or(browser_configured_effort)
                .or_else(|| Some(fallback_effort.to_string()))
                .or(e);
            return (p, m, final_effort);
        }

        let Some(spec) = builtin else {
            return self.resolve_thread_selection_defaults(
                requested_provider,
                requested_model,
                requested_effort,
            );
        };

        if spec.model_tier == RoleModelTier::Lightweight {
            let explicit_model = requested_model
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"));
            if explicit_model.is_none() {
                let canon_prov = requested_provider
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
                    .map(|raw| {
                        canonical_thread_provider_id(raw)
                            .map(str::to_string)
                            .unwrap_or_else(|| raw.to_string())
                    });

                if let Some(def) = self.default_delegation.as_ref() {
                    let def_prov = canonical_thread_provider_id(&def.provider)
                        .map(str::to_string)
                        .unwrap_or_else(|| def.provider.trim().to_string());
                    let def_model = def.model.trim().to_string();
                    let provider_matches = canon_prov
                        .as_deref()
                        .map(|p| def_prov.eq_ignore_ascii_case(p))
                        .unwrap_or(true);
                    let allowed = self.stack.is_empty()
                        || self.stack.iter().any(|entry| {
                            entry.enabled
                                && entry.provider.eq_ignore_ascii_case(&def_prov)
                                && entry.model.eq_ignore_ascii_case(&def_model)
                        });
                    if provider_matches && allowed && is_lightweight_model_id(&def_model) {
                        let resolved_effort = explicit_effort
                            .or_else(|| Some(spec.default_effort.to_string()))
                            .or_else(|| def.effort.clone());
                        return (Some(def_prov), Some(def_model), resolved_effort);
                    }
                }

                if let Some(light) = self.stack.iter().find(|entry| {
                    entry.enabled
                        && is_lightweight_model_id(&entry.model)
                        && canon_prov
                            .as_deref()
                            .map(|p| entry.provider.eq_ignore_ascii_case(p))
                            .unwrap_or(true)
                }) {
                    let resolved_effort = explicit_effort
                        .or_else(|| Some(spec.default_effort.to_string()))
                        .or_else(|| light.effort.clone());
                    return (
                        Some(light.provider.clone()),
                        Some(light.model.clone()),
                        resolved_effort,
                    );
                }
            }

            let (p, m, settings_effort) = self.resolve_thread_selection_defaults(
                requested_provider,
                requested_model,
                requested_effort,
            );
            let resolved_effort = explicit_effort
                .or_else(|| Some(spec.default_effort.to_string()))
                .or(settings_effort);
            return (p, m, resolved_effort);
        }

        let (p, m, settings_effort) = self.resolve_thread_selection_defaults(
            requested_provider,
            requested_model,
            requested_effort,
        );
        let resolved_effort = match explicit_effort {
            Some(eff) => Some(eff),
            None => settings_effort.or_else(|| Some(spec.default_effort.to_string())),
        };
        (p, m, resolved_effort)
    }

    /// Applies configured default delegation or enabled stack defaults when the
    /// caller omits `--provider` and/or `--model` for a thread subagent.
    pub fn resolve_thread_selection_defaults(
        &self,
        requested_provider: Option<&str>,
        requested_model: Option<&str>,
        requested_effort: Option<&str>,
    ) -> (Option<String>, Option<String>, Option<String>) {
        let canon_prov = requested_provider
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
            .map(|raw| {
                canonical_thread_provider_id(raw)
                    .map(str::to_string)
                    .unwrap_or_else(|| raw.to_string())
            });
        let clean_model = requested_model
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
            .map(str::to_string);
        let clean_effort = requested_effort
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
            .map(str::to_string);

        if clean_model.is_none() {
            if let Some(ref p) = canon_prov {
                if let Some(def) = self
                    .default_delegation
                    .as_ref()
                    .filter(|d| d.provider.eq_ignore_ascii_case(p))
                {
                    let allowed = self.stack.is_empty()
                        || self.stack.iter().any(|entry| {
                            entry.enabled
                                && entry.provider.eq_ignore_ascii_case(&def.provider)
                                && entry.model.eq_ignore_ascii_case(&def.model)
                        });
                    if allowed {
                        return (
                            canon_prov,
                            Some(def.model.clone()),
                            clean_effort.or_else(|| def.effort.clone()),
                        );
                    }
                }
                if let Some(first) = self
                    .stack
                    .iter()
                    .find(|e| e.enabled && e.provider.eq_ignore_ascii_case(p))
                {
                    return (
                        canon_prov,
                        Some(first.model.clone()),
                        clean_effort.or_else(|| first.effort.clone()),
                    );
                }
                return (canon_prov, None, clean_effort);
            }
            if let Some((dp, dm, de)) = resolve_default_delegation(self) {
                return (Some(dp), Some(dm), clean_effort.or(de));
            }
            return (None, None, clean_effort);
        }

        if let (None, Some(ref m)) = (&canon_prov, &clean_model) {
            if let Some(def) = self
                .default_delegation
                .as_ref()
                .filter(|d| d.model.eq_ignore_ascii_case(m.trim()))
            {
                return (
                    Some(def.provider.clone()),
                    clean_model,
                    clean_effort.or_else(|| def.effort.clone()),
                );
            }
            if let Some(matched) = self
                .stack
                .iter()
                .find(|e| e.enabled && e.model.eq_ignore_ascii_case(m.trim()))
            {
                return (
                    Some(matched.provider.clone()),
                    clean_model,
                    clean_effort.or_else(|| matched.effort.clone()),
                );
            }
        }

        if let (Some(ref p), Some(ref m)) = (&canon_prov, &clean_model) {
            if clean_effort.is_none() {
                if let Some(def) = self.default_delegation.as_ref().filter(|d| {
                    d.provider.eq_ignore_ascii_case(p) && d.model.eq_ignore_ascii_case(m)
                }) {
                    return (canon_prov, clean_model, def.effort.clone());
                }
                if let Some(matched) = self.stack.iter().find(|e| {
                    e.enabled
                        && e.provider.eq_ignore_ascii_case(p)
                        && e.model.eq_ignore_ascii_case(m)
                }) {
                    return (canon_prov, clean_model, matched.effort.clone());
                }
            }
        }

        (canon_prov, clean_model, clean_effort)
    }
}

/// Applies configured default delegation or single-entry stack defaults when the
/// caller omits `--provider` and/or `--model` for a thread subagent.
pub fn resolve_thread_selection_defaults(
    settings: &SubagentSettings,
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
) -> (Option<String>, Option<String>, Option<String>) {
    settings.resolve_thread_selection_defaults(
        provider.as_deref(),
        model.as_deref(),
        effort.as_deref(),
    )
}

pub fn is_heavy_or_deep_thinking_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    lower.contains("thinking")
        || lower.contains("argon")
        || lower.contains("opus")
        || lower.contains("pro-high")
        || lower.contains("heavy")
}

pub fn is_lightweight_model_id(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    lower.contains("hydrogen")
        || lower.contains("nano")
        || lower.contains("flash")
        || lower.contains("haiku")
        || lower.contains("mini")
        || lower.contains("lite")
        || lower.contains("fast")
        || lower.contains("sonnet-5-5")
}

/// Picks a fast/lightweight model for `provider` from `available_models` (if non-empty)
/// or known fast defaults before ever falling back to a heavy parent model.
pub fn preferred_lightweight_model(
    provider: &str,
    available_models: &[String],
    parent_model: Option<&str>,
) -> Option<String> {
    let canon = canonical_thread_provider_id(provider).unwrap_or(provider);
    let valid_available: Vec<&String> = available_models
        .iter()
        .filter(|m| {
            let trimmed = m.trim();
            !trimmed.is_empty()
                && !trimmed.eq_ignore_ascii_case("inherit")
                && !crate::chat::models::model_likely_belongs_to_another_provider(canon, trimmed)
        })
        .collect();

    let find_matching = |needles: &[&str]| -> Option<String> {
        for needle in needles {
            if let Some(found) = valid_available
                .iter()
                .find(|m| m.to_ascii_lowercase().contains(needle))
            {
                return Some((*found).clone());
            }
        }
        None
    };

    let first_non_heavy = || -> Option<String> {
        valid_available
            .iter()
            .find(|m| !is_heavy_or_deep_thinking_model(m))
            .map(|m| (*m).clone())
    };

    let fallback_parent = || -> Option<String> {
        parent_model
            .map(str::trim)
            .filter(|m| {
                !m.is_empty()
                    && !m.eq_ignore_ascii_case("inherit")
                    && !is_heavy_or_deep_thinking_model(m)
                    && !crate::chat::models::model_likely_belongs_to_another_provider(canon, m)
            })
            .map(str::to_string)
    };

    match canon.to_ascii_lowercase().as_str() {
        "antigravity" => {
            if let Some(exact) = valid_available
                .iter()
                .find(|m| m.eq_ignore_ascii_case("gemini-4-hydrogen"))
            {
                return Some((*exact).clone());
            }
            if let Some(hydrogen) = find_matching(&["hydrogen", "flash", "lite", "haiku"]) {
                return Some(hydrogen);
            }
            if let Some(non_heavy) = first_non_heavy() {
                return Some(non_heavy);
            }
            Some("gemini-4-hydrogen".to_string())
        }
        "claude" => {
            if let Some(fast) = find_matching(&["haiku", "sonnet"]) {
                return Some(fast);
            }
            if let Some(non_heavy) = first_non_heavy() {
                return Some(non_heavy);
            }
            Some("claude-haiku-4-5".to_string())
        }
        "grok" => find_matching(&["fast", "mini"])
            .or_else(first_non_heavy)
            .or_else(|| valid_available.first().map(|m| (*m).clone()))
            .or_else(fallback_parent),
        "codex" => find_matching(&["mini", "fast"])
            .or_else(first_non_heavy)
            .or_else(|| valid_available.first().map(|m| (*m).clone()))
            .or_else(fallback_parent),
        "gemini" => find_matching(&["flash", "lite"])
            .or_else(first_non_heavy)
            .or_else(|| valid_available.first().map(|m| (*m).clone()))
            .or_else(fallback_parent),
        _ => find_matching(&["flash", "haiku", "mini", "fast", "lite"])
            .or_else(first_non_heavy)
            .or_else(|| valid_available.first().map(|m| (*m).clone()))
            .or_else(fallback_parent),
    }
}

/// Alias for `preferred_lightweight_model` used across subagent and swarm spawn paths.
pub fn pick_lightweight_model_for_provider(
    provider: &str,
    available_models: &[String],
    parent_model: Option<&str>,
) -> Option<String> {
    preferred_lightweight_model(provider, available_models, parent_model)
}

/// Sanitizes subagent reasoning effort so parent `persist::last_effort()` values such as
/// `"xhigh"`, `"max"`, or `"ultra"` are never inherited implicitly, and explicit ultra-high
/// efforts are clamped to `"high"` on lightweight/non-thinking models.
pub fn sanitize_subagent_effort(
    provider: &str,
    target_model: Option<&str>,
    parent_model: Option<&str>,
    requested_effort: Option<&str>,
) -> Option<String> {
    let raw = requested_effort
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))?;
    let eff = normalize_effort(raw).unwrap_or_else(|| raw.to_ascii_lowercase());
    let eff = crate::chat::models::resolve_effective_effort_for_provider(
        provider,
        None,
        target_model,
        Some(&eff),
    )?;
    if matches!(eff.as_str(), "xhigh" | "max" | "ultra") {
        let should_clamp = match target_model.map(str::trim).filter(|s| !s.is_empty()) {
            Some(target) => {
                let differs_from_parent = parent_model
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .is_none_or(|pm| !pm.eq_ignore_ascii_case(target));
                is_lightweight_model_id(target)
                    || (differs_from_parent && !is_heavy_or_deep_thinking_model(target))
            }
            None => true,
        };
        if should_clamp {
            return Some("high".to_string());
        }
    }
    Some(eff)
}

/// Enforces `Settings -> Subagents` stack and override rules before spawning or
/// hot-switching a cross-provider child thread or swarm worker.
pub fn check_stack_policy(
    settings: &SubagentSettings,
    provider: Option<&str>,
    model: Option<&str>,
    override_stack: bool,
) -> Result<(), String> {
    let canon_prov = provider.and_then(canonical_thread_provider_id).or(provider);
    let mut effective_enabled: Vec<SubagentStackEntry> = settings
        .stack
        .iter()
        .filter(|e| e.enabled)
        .cloned()
        .collect();
    if effective_enabled.is_empty() {
        if let Some(def) = settings.default_delegation.as_ref() {
            effective_enabled.push(SubagentStackEntry {
                provider: def.provider.clone(),
                model: def.model.clone(),
                effort: def.effort.clone(),
                enabled: true,
            });
        }
    }
    if effective_enabled.is_empty() {
        if settings.override_policy == OverridePolicy::Strict {
            return Err(
                "Subagent model stack has no enabled entries under `strict` override policy. Enable at least one model in Settings -> Subagents."
                    .to_string(),
            );
        }
        return Ok(());
    }

    let in_stack = match (canon_prov, model.map(str::trim).filter(|s| !s.is_empty())) {
        (Some(p), Some(m)) => effective_enabled
            .iter()
            .any(|e| e.provider == p && e.model.eq_ignore_ascii_case(m)),
        (Some(p), None) => effective_enabled.iter().any(|e| e.provider == p),
        (None, Some(m)) => effective_enabled
            .iter()
            .any(|e| e.model.eq_ignore_ascii_case(m)),
        (None, None) => true,
    };
    if in_stack {
        return Ok(());
    }

    let target_label = match (canon_prov, model.filter(|s| !s.trim().is_empty())) {
        (Some(p), Some(m)) => format!("{p}/{m}"),
        (Some(p), None) => p.to_string(),
        (None, Some(m)) => m.to_string(),
        (None, None) => "default".to_string(),
    };
    let stack_summary: Vec<String> = effective_enabled
        .iter()
        .map(|e| format!("{}/{}", e.provider, e.model))
        .collect();
    let guidance = match (settings.default_delegation.as_ref(), stack_summary.as_slice()) {
        (Some(def), _) => format!(
            "Omit `--provider` and `--model` to use your configured default (`{}/{}`), or pick from the enabled stack: [{}].",
            def.provider,
            def.model,
            stack_summary.join(", ")
        ),
        (None, _) => format!(
            "Omit `--provider` and `--model` to use the enabled stack default (`{}`), or pick from: [{}].",
            stack_summary.first().map(String::as_str).unwrap_or(""),
            stack_summary.join(", ")
        ),
    };
    match settings.override_policy {
        OverridePolicy::Allow => Ok(()),
        OverridePolicy::Ask => {
            if override_stack {
                Ok(())
            } else {
                Err(format!(
                    "`{target_label}` is outside the configured Subagents stack (override policy: ask). {guidance} Confirm with the user before retrying with `--override-stack`."
                ))
            }
        }
        OverridePolicy::Strict => Err(format!(
            "`{target_label}` is blocked by Settings -> Subagents (override policy: strict). {guidance}"
        )),
    }
}

fn scope_roles_dir(scope: &str, config_dir: &Path, workspace_path: Option<&Path>) -> Result<PathBuf, String> {
    match scope.trim().to_ascii_lowercase().as_str() {
        "global" => Ok(roles_dir(config_dir)),
        "workspace" => workspace_path
            .map(workspace_agents_dir)
            .ok_or_else(|| "Workspace scope requires an active workspace directory.".to_string()),
        other => Err(format!("Unsupported role scope `{other}` (expected `global` or `workspace`).")),
    }
}

fn scan_roles_in_dir(dir: &Path, scope: &str, out: &mut Vec<SubagentRoleRecord>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    files.sort();
    for path in files {
        let Some(slug) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else {
            continue;
        };
        let Ok(parsed) = load_role_from_path(&path) else {
            continue;
        };
        out.push(SubagentRoleRecord {
            slug,
            scope: scope.to_string(),
            path: path.to_string_lossy().to_string(),
            command: parsed.command,
            description: parsed.description,
            provider: parsed.provider,
            model: parsed.model,
            effort: parsed.effort,
            workspace: parsed.workspace,
            default_node_id: parsed.default_node_id,
            body: parsed.body,
        });
    }
}

fn append_plugin_roles(
    plugins: &[crate::plugin_runtime::types::DiscoveredPlugin],
    out: &mut Vec<SubagentRoleRecord>,
) {
    for plugin in plugins {
        if !plugin.enabled {
            continue;
        }
        let scope = format!("plugin:{}", plugin.dir_id);
        for agent in &plugin.agents {
            let slug = agent.slug.trim();
            if slug.is_empty()
                || out
                    .iter()
                    .any(|existing| existing.slug.eq_ignore_ascii_case(slug))
            {
                continue;
            }
            out.push(SubagentRoleRecord {
                slug: slug.to_string(),
                scope: scope.clone(),
                path: agent.path.to_string_lossy().to_string(),
                command: "auto".to_string(),
                description: agent.description.clone(),
                provider: agent.provider.clone(),
                model: agent.model.clone(),
                effort: agent.effort.clone(),
                workspace: agent.workspace.clone(),
                default_node_id: None,
                body: agent.body.clone(),
            });
        }
    }
}

pub fn list_roles_in_roots(config_dir: &Path, workspace_path: Option<&Path>) -> Vec<SubagentRoleRecord> {
    let mut out = Vec::new();
    if let Some(ws) = workspace_path {
        scan_roles_in_dir(&workspace_agents_dir(ws), "workspace", &mut out);
    }
    scan_roles_in_dir(&roles_dir(config_dir), "global", &mut out);
    let plugins = if cfg!(test) {
        let settings = crate::plugin_runtime::types::PluginRuntimeSettings {
            enable_shared_system_roots: false,
            ..Default::default()
        };
        crate::plugin_runtime::registry::discover_plugins_at(
            config_dir,
            None,
            workspace_path,
            &settings,
        )
    } else {
        crate::plugin_runtime::registry::discover_plugins(workspace_path)
    };
    append_plugin_roles(&plugins, &mut out);
    out
}

fn append_builtin_roles(out: &mut Vec<SubagentRoleRecord>) {
    for spec in crate::dispatch::role::list_builtin_roles() {
        if out
            .iter()
            .any(|existing| existing.slug.eq_ignore_ascii_case(spec.slug))
        {
            continue;
        }
        out.push(SubagentRoleRecord {
            slug: spec.slug.to_string(),
            scope: "builtin".to_string(),
            path: format!("builtin://{}", spec.slug),
            command: "auto".to_string(),
            description: Some(spec.description.to_string()),
            provider: None,
            model: None,
            effort: Some(spec.default_effort.to_string()),
            workspace: None,
            default_node_id: None,
            body: spec.instructions.to_string(),
        });
    }
}

pub fn list_roles(workspace_path: Option<&Path>) -> Vec<SubagentRoleRecord> {
    if cfg!(test) {
        let mut out = workspace_path
            .map(|ws| {
                let mut rows = Vec::new();
                scan_roles_in_dir(&workspace_agents_dir(ws), "workspace", &mut rows);
                let settings = crate::plugin_runtime::types::PluginRuntimeSettings {
                    enable_shared_system_roots: false,
                    ..Default::default()
                };
                let plugins = crate::plugin_runtime::registry::discover_plugins_at(
                    &roaming_app_dir(),
                    None,
                    Some(ws),
                    &settings,
                );
                append_plugin_roles(&plugins, &mut rows);
                rows
            })
            .unwrap_or_default();
        append_builtin_roles(&mut out);
        return out;
    }
    let mut out = list_roles_in_roots(&roaming_app_dir(), workspace_path);
    append_builtin_roles(&mut out);
    out
}

pub fn save_role_in_roots(
    config_dir: &Path,
    workspace_path: Option<&Path>,
    input: SaveSubagentRoleInput,
) -> Result<SubagentRoleRecord, String> {
    let slug = input.slug.trim().to_string();
    if !is_alias_name(&slug) {
        return Err(
            "Role slug must contain only letters, numbers, `-`, or `_` without spaces or path separators."
                .to_string(),
        );
    }
    let dir = scope_roles_dir(&input.scope, config_dir, workspace_path)?;
    fs::create_dir_all(&dir).map_err(|err| format!("Failed to prepare roles folder: {err}"))?;

    let provider = match input.provider.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(canonical_provider_or_err(raw)?),
        None => None,
    };
    let effort = clean_optional_effort(input.effort.as_deref())?;
    let workspace = match input.workspace.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(
            normalize_workspace_mode(raw)
                .ok_or_else(|| format!("Invalid workspace mode `{raw}`."))?,
        ),
        None => None,
    };
    let command = {
        let trimmed = input.command.trim();
        if !trimmed.is_empty() {
            trimmed.to_string()
        } else if let Some(ref prov) = provider {
            prov.clone()
        } else {
            return Err("Role requires a non-empty `command` or `provider`.".to_string());
        }
    };
    let description = input
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let model = input
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let default_node_id = input
        .default_node_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("local"))
        .map(str::to_string);
    let role = RoleFile {
        command: command.clone(),
        description: description.clone(),
        provider: provider.clone(),
        model: model.clone(),
        effort: effort.clone(),
        workspace: workspace.clone(),
        default_node_id: default_node_id.clone(),
        body: input.body.trim().to_string(),
    };

    let dest = dir.join(format!("{slug}.md"));
    fs::write(&dest, format_role_markdown(&role))
        .map_err(|err| format!("Failed to write role file: {err}"))?;
    let _ = crate::dispatch::cli::install_dispatch_skill();

    Ok(SubagentRoleRecord {
        slug,
        scope: input.scope.trim().to_ascii_lowercase(),
        path: dest.to_string_lossy().to_string(),
        command,
        description,
        provider,
        model,
        effort,
        workspace,
        default_node_id,
        body: role.body,
    })
}

pub fn delete_role_in_roots(
    config_dir: &Path,
    workspace_path: Option<&Path>,
    scope: &str,
    slug: &str,
) -> Result<(), String> {
    let slug = slug.trim();
    if !is_alias_name(slug) {
        return Err("Invalid role slug.".to_string());
    }
    let dir = scope_roles_dir(scope, config_dir, workspace_path)?;
    let target = dir.join(format!("{slug}.md"));
    if target.is_file() {
        fs::remove_file(&target).map_err(|err| format!("Failed to remove role file: {err}"))?;
        let _ = crate::dispatch::cli::install_dispatch_skill();
    }
    Ok(())
}

pub fn save_role(
    workspace_path: Option<&Path>,
    input: SaveSubagentRoleInput,
) -> Result<SubagentRoleRecord, String> {
    save_role_in_roots(&roaming_app_dir(), workspace_path, input)
}

pub fn delete_role(
    workspace_path: Option<&Path>,
    scope: &str,
    slug: &str,
) -> Result<(), String> {
    delete_role_in_roots(&roaming_app_dir(), workspace_path, scope, slug)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kite-subagent-settings-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn normalize_and_stack_override_policy_enforce_allow_ask_and_strict() {
        let settings = normalize_settings(SubagentSettings {
            stack: vec![
                SubagentStackEntry {
                    provider: "agy".to_string(),
                    model: "gemini-3-flash".to_string(),
                    effort: Some("LOW".to_string()),
                    enabled: true,
                },
                SubagentStackEntry {
                    provider: "antigravity".to_string(),
                    model: "gemini-3-flash".to_string(),
                    effort: Some("medium".to_string()),
                    enabled: true,
                },
                SubagentStackEntry {
                    provider: "grok".to_string(),
                    model: "grok-4.7-fast".to_string(),
                    effort: None,
                    enabled: false,
                },
            ],
            default_delegation: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-3-flash".to_string(),
                effort: Some("low".to_string()),
            }),
            default_orchestrator: None,
            browser_delegation: None,
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        })
        .unwrap();

        assert_eq!(settings.stack.len(), 2);
        assert_eq!(settings.stack[0].provider, "antigravity");
        assert_eq!(settings.stack[0].effort.as_deref(), Some("medium"));

        // Enabled model passes without override
        assert!(check_stack_policy(&settings, Some("antigravity"), Some("gemini-3-flash"), false).is_ok());

        // Disabled or external model under `ask` requires `--override-stack`
        assert!(check_stack_policy(&settings, Some("grok"), Some("grok-4.7-fast"), false).is_err());
        assert!(check_stack_policy(&settings, Some("grok"), Some("grok-4.7-fast"), true).is_ok());

        // Under `strict`, even `--override-stack` cannot bypass
        let strict = SubagentSettings {
            override_policy: OverridePolicy::Strict,
            ..settings.clone()
        };
        assert!(check_stack_policy(&strict, Some("grok"), Some("grok-4.7-fast"), true).is_err());
        assert!(check_stack_policy(&strict, Some("antigravity"), Some("gemini-3-flash"), false).is_ok());

        // Default delegation resolution kicks in when omitted
        let (p, m, e) = resolve_thread_selection_defaults(&settings, None, None, None);
        assert_eq!(p.as_deref(), Some("antigravity"));
        assert_eq!(m.as_deref(), Some("gemini-3-flash"));
        assert_eq!(e.as_deref(), Some("low"));

        // Default delegation outside enabled stack is rejected on normalize/save, and
        // stale JSON safely clears default_delegation without losing curated stack entries.
        let out_of_stack = normalize_settings(SubagentSettings {
            stack: settings.stack.clone(),
            default_delegation: Some(DefaultDelegation {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
            }),
            default_orchestrator: None,
            browser_delegation: None,
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        });
        assert!(out_of_stack.is_err());

        let stale_raw = r#"{
            "stack": [{"provider":"antigravity","model":"gemini-3-flash","effort":"low","enabled":true}],
            "defaultDelegation": {"provider":"grok","model":"grok-4.7-build-fast","effort":"low"},
            "overridePolicy": "ask"
        }"#;
        let recovered = parse_subagent_settings_json(stale_raw);
        assert_eq!(recovered.stack.len(), 1);
        assert!(recovered.default_delegation.is_none());

        // Real SQLite app_state persistence roundtrip
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
            [],
        )
        .unwrap();
        save_subagent_settings_in_db(&conn, settings.clone()).unwrap();
        let loaded = get_subagent_settings_from_db(&conn);
        assert_eq!(loaded.stack.len(), 2);
        assert_eq!(loaded.default_delegation, settings.default_delegation);
        assert_eq!(loaded.override_policy, OverridePolicy::Ask);
    }

    #[test]
    fn legacy_default_delegation_with_empty_stack_upgrades_to_ask_and_populates_stack() {
        assert_eq!(SubagentSettings::default().override_policy, OverridePolicy::Ask);

        let legacy_raw = r#"{
            "stack": [],
            "defaultDelegation": {
                "provider": "antigravity",
                "model": "gemini-4-hydrogen",
                "effort": null
            },
            "overridePolicy": "allow"
        }"#;
        let recovered = parse_subagent_settings_json(legacy_raw);
        assert_eq!(recovered.override_policy, OverridePolicy::Ask);
        assert_eq!(recovered.stack.len(), 1);
        assert_eq!(recovered.stack[0].provider, "antigravity");
        assert_eq!(recovered.stack[0].model, "gemini-4-hydrogen");
        assert!(recovered.stack[0].enabled);

        let (prov, model, _effort) = resolve_thread_selection_defaults(
            &recovered,
            None,
            Some("gemini-4-hydrogen".to_string()),
            None,
        );
        assert_eq!(prov.as_deref(), Some("antigravity"));
        assert_eq!(model.as_deref(), Some("gemini-4-hydrogen"));

        assert!(check_stack_policy(&recovered, Some("antigravity"), Some("gemini-4-hydrogen"), false).is_ok());
        let err = check_stack_policy(&recovered, Some("grok"), Some("grok-4.7"), false).unwrap_err();
        assert!(err.contains("--override-stack"), "unexpected error: {err}");
        assert!(check_stack_policy(&recovered, Some("grok"), Some("grok-4.7"), true).is_ok());

        let mut stack_only = recovered.clone();
        stack_only.default_delegation = None;
        let stack_only_err =
            check_stack_policy(&stack_only, Some("grok"), Some("grok-4.7"), false).unwrap_err();
        assert!(
            stack_only_err.contains("Omit `--provider` and `--model` to use the enabled stack default"),
            "unexpected stack-only error: {stack_only_err}"
        );
    }

    #[test]
    fn role_crud_roundtrips_global_and_workspace_agents_files() {
        let cfg = temp_root("cfg");
        let ws = temp_root("ws");

        let saved_global = save_role_in_roots(
            &cfg,
            Some(&ws),
            SaveSubagentRoleInput {
                scope: "global".to_string(),
                slug: "fast-checker".to_string(),
                command: "grok".to_string(),
                description: Some("Fast diff reviewer".to_string()),
                provider: Some("grok".to_string()),
                model: Some("grok-4.7-fast".to_string()),
                effort: Some("low".to_string()),
                workspace: Some("inherit".to_string()),
                default_node_id: Some("  vps-1 ".to_string()),
                body: "Inspect the modified files cleanly.".to_string(),
            },
        )
        .unwrap();
        assert_eq!(saved_global.scope, "global");
        assert_eq!(saved_global.default_node_id.as_deref(), Some("vps-1"));
        assert!(Path::new(&saved_global.path).is_file());

        let saved_ws = save_role_in_roots(
            &cfg,
            Some(&ws),
            SaveSubagentRoleInput {
                scope: "workspace".to_string(),
                slug: "repo-auditor".to_string(),
                command: "codex".to_string(),
                description: None,
                provider: Some("codex".to_string()),
                model: Some("gpt-5.3-codex".to_string()),
                effort: Some("medium".to_string()),
                workspace: Some("share".to_string()),
                default_node_id: Some("local".to_string()),
                body: "Audit repository invariants.".to_string(),
            },
        )
        .unwrap();
        assert!(saved_ws.path.contains(".kite"));
        assert_eq!(saved_ws.default_node_id, None);

        let listed = list_roles_in_roots(&cfg, Some(&ws));
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].slug, "repo-auditor");
        assert_eq!(listed[0].default_node_id, None);
        assert_eq!(listed[1].slug, "fast-checker");
        assert_eq!(listed[1].default_node_id.as_deref(), Some("vps-1"));

        let bad = save_role_in_roots(
            &cfg,
            Some(&ws),
            SaveSubagentRoleInput {
                scope: "global".to_string(),
                slug: "../escape".to_string(),
                command: "grok".to_string(),
                description: None,
                provider: None,
                model: None,
                effort: None,
                workspace: None,
                default_node_id: None,
                body: "x".to_string(),
            },
        );
        assert!(bad.is_err());

        delete_role_in_roots(&cfg, Some(&ws), "global", "fast-checker").unwrap();
        assert_eq!(list_roles_in_roots(&cfg, Some(&ws)).len(), 1);

        let _ = fs::remove_dir_all(&cfg);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn lightweight_model_picker_effort_clamp_and_partial_provider_stack_resolution() {
        let agy_catalog = vec![
            "gemini-4-argon".to_string(),
            "gemini-4-hydrogen".to_string(),
            "gemini-3.8-flash".to_string(),
            "claude-opus-4-6".to_string(),
        ];
        assert_eq!(
            pick_lightweight_model_for_provider("antigravity", &agy_catalog, Some("gemini-4-argon")).as_deref(),
            Some("gemini-4-hydrogen")
        );
        assert_eq!(
            pick_lightweight_model_for_provider("antigravity", &[], Some("gemini-4-hydrogen")).as_deref(),
            Some("gemini-4-hydrogen")
        );

        let claude_catalog = vec![
            "claude-opus-4-6".to_string(),
            "claude-haiku-4-5".to_string(),
        ];
        assert_eq!(
            pick_lightweight_model_for_provider("claude", &claude_catalog, Some("claude-opus-4-6")).as_deref(),
            Some("claude-haiku-4-5")
        );
        assert_eq!(
            pick_lightweight_model_for_provider("claude", &[], Some("claude-opus-4-6")).as_deref(),
            Some("claude-haiku-4-5")
        );

        // Effort sanitizer: None / "inherit" -> None; clamps xhigh/max/ultra to high on lightweight models; preserves low/medium/high.
        assert_eq!(
            sanitize_subagent_effort("antigravity", Some("gemini-3.8-flash"), Some("gemini-4-argon"), None),
            None
        );
        assert_eq!(
            sanitize_subagent_effort("antigravity", Some("gemini-3.8-flash"), Some("gemini-4-argon"), Some("inherit")),
            None
        );
        for ultra_eff in ["xhigh", "max", "ultra"] {
            assert_eq!(
                sanitize_subagent_effort(
                    "antigravity",
                    Some("gemini-3.8-flash"),
                    Some("gemini-4-argon"),
                    Some(ultra_eff),
                )
                .as_deref(),
                Some("high"),
                "expected {ultra_eff} to clamp to high on lightweight model"
            );
        }
        for safe_eff in ["low", "medium", "high"] {
            assert_eq!(
                sanitize_subagent_effort(
                    "antigravity",
                    Some("gemini-3.8-flash"),
                    Some("gemini-4-argon"),
                    Some(safe_eff),
                )
                .as_deref(),
                Some(safe_eff)
            );
        }
        assert_eq!(
            sanitize_subagent_effort(
                "antigravity",
                Some("gemini-pro-orchestrator-neon"),
                Some("gemini-4-neon"),
                Some("high"),
            ),
            None,
            "orchestrator models do not accept --effort"
        );

        // Partial `--provider` stack resolution when `--model` is omitted
        let settings = normalize_settings(SubagentSettings {
            stack: vec![
                SubagentStackEntry {
                    provider: "antigravity".to_string(),
                    model: "gemini-3.8-flash".to_string(),
                    effort: Some("low".to_string()),
                    enabled: true,
                },
                SubagentStackEntry {
                    provider: "grok".to_string(),
                    model: "grok-4.7-build-fast".to_string(),
                    effort: Some("medium".to_string()),
                    enabled: true,
                },
            ],
            default_delegation: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-3.8-flash".to_string(),
                effort: Some("low".to_string()),
            }),
            default_orchestrator: None,
            browser_delegation: None,
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        })
        .unwrap();

        let (prov, model, effort) =
            settings.resolve_thread_selection_defaults(Some("grok"), None, None);
        assert_eq!(prov.as_deref(), Some("grok"));
        assert_eq!(model.as_deref(), Some("grok-4.7-build-fast"));
        assert_eq!(effort.as_deref(), Some("medium"));
    }

    #[test]
    fn list_roles_appends_enabled_plugin_agents_without_overriding_higher_priority_slugs() {
        let cfg = temp_root("plugin-roles-cfg");
        let ws = temp_root("plugin-roles-ws");

        save_role_in_roots(
            &cfg,
            Some(&ws),
            SaveSubagentRoleInput {
                scope: "workspace".to_string(),
                slug: "reviewer".to_string(),
                command: "auto".to_string(),
                description: Some("Workspace reviewer".to_string()),
                provider: None,
                model: None,
                effort: None,
                workspace: Some("inherit".to_string()),
                default_node_id: None,
                body: "Workspace reviewer body.".to_string(),
            },
        )
        .unwrap();

        let ws_plugin = ws.join(".agents").join("plugins").join("android-cli");
        fs::create_dir_all(ws_plugin.join("agents")).unwrap();
        fs::write(ws_plugin.join("plugin.json"), r#"{"name":"android-cli"}"#).unwrap();
        fs::write(
            ws_plugin.join("agents").join("reviewer.md"),
            "---\ndescription: Plugin reviewer override attempt\n---\nPlugin reviewer body.\n",
        )
        .unwrap();
        fs::write(
            ws_plugin.join("agents").join("avd-specialist.md"),
            "---\ndescription: Inspect AVD emulators\nprovider: gemini\nmodel: gemini-2.5-flash\neffort: low\nworkspace: inherit\n---\nRun emulator checks safely.\n",
        )
        .unwrap();

        let disabled_plugin = cfg.join("plugins").join("disabled-ext");
        fs::create_dir_all(disabled_plugin.join("agents")).unwrap();
        fs::write(disabled_plugin.join("plugin.json"), r#"{"name":"disabled-ext"}"#).unwrap();
        fs::write(
            disabled_plugin.join("agents").join("hidden-role.md"),
            "---\ndescription: Should be skipped\n---\nHidden.\n",
        )
        .unwrap();
        crate::plugin_runtime::registry::set_plugin_enabled_at(&cfg, "disabled-ext", false)
            .unwrap();

        let listed = list_roles_in_roots(&cfg, Some(&ws));
        assert_eq!(listed.len(), 2);

        let reviewer = listed.iter().find(|r| r.slug == "reviewer").unwrap();
        assert_eq!(reviewer.scope, "workspace");
        assert_eq!(reviewer.body, "Workspace reviewer body.");

        let avd = listed.iter().find(|r| r.slug == "avd-specialist").unwrap();
        assert_eq!(avd.scope, "plugin:android-cli");
        assert_eq!(avd.command, "auto");
        assert_eq!(avd.description.as_deref(), Some("Inspect AVD emulators"));
        assert_eq!(avd.provider.as_deref(), Some("gemini"));
        assert_eq!(avd.model.as_deref(), Some("gemini-2.5-flash"));
        assert_eq!(avd.effort.as_deref(), Some("low"));
        assert_eq!(avd.workspace.as_deref(), Some("inherit"));
        assert_eq!(avd.body, "Run emulator checks safely.");
        assert!(!listed.iter().any(|r| r.slug == "hidden-role"));

        let via_list_roles = list_roles(Some(&ws));
        assert!(via_list_roles
            .iter()
            .any(|r| r.slug == "avd-specialist" && r.scope == "plugin:android-cli"));

        let _ = fs::remove_dir_all(&cfg);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn default_orchestrator_survives_normalize_and_sqlite_without_touching_stack() {
        let raw = r#"{
            "stack": [{"provider":"antigravity","model":"gemini-4-hydrogen","effort":"low","enabled":true}],
            "defaultDelegation": {"provider":"antigravity","model":"gemini-4-hydrogen","effort":"low"},
            "defaultOrchestrator": {"provider":"agy","model":"gemini-4-neon","effort":"high"},
            "overridePolicy": "ask"
        }"#;
        let parsed = parse_subagent_settings_json(raw);
        let serialized = serde_json::to_value(&parsed).unwrap();
        assert_eq!(serialized["defaultOrchestrator"]["provider"], "antigravity");
        assert_eq!(serialized["defaultOrchestrator"]["model"], "gemini-4-neon");
        assert_eq!(serialized["defaultOrchestrator"]["effort"], "high");
        assert_eq!(parsed.stack.len(), 1);
        assert_eq!(
            parsed.resolve_default_orchestrator(),
            Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-neon".to_string(),
                effort: Some("high".to_string()),
            })
        );

        // Orchestrator model does NOT have to exist in curated lightweight worker stack
        assert!(!parsed.stack.iter().any(|e| e.model == "gemini-4-neon"));

        // Empty model id in default_orchestrator is rejected cleanly on normalize/save
        let invalid = normalize_settings(SubagentSettings {
            default_orchestrator: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "   ".to_string(),
                effort: None,
            }),
            ..parsed.clone()
        });
        assert!(invalid.is_err());

        // Real SQLite roundtrip preserves default_orchestrator independently
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
            [],
        )
        .unwrap();
        save_subagent_settings_in_db(&conn, parsed.clone()).unwrap();
        let loaded = get_subagent_settings_from_db(&conn);
        assert_eq!(loaded.default_orchestrator, parsed.default_orchestrator);
        assert_eq!(loaded.stack, parsed.stack);
    }

    #[test]
    fn parse_subagent_settings_json_preserves_valid_default_delegation_when_orchestrator_is_corrupt() {
        let blank_orch_raw = r#"{
            "stack": [{"provider":"antigravity","model":"gemini-4-hydrogen","effort":"low","enabled":true}],
            "defaultDelegation": {"provider":"antigravity","model":"gemini-4-hydrogen","effort":"low"},
            "defaultOrchestrator": {"provider":"antigravity","model":"   ","effort":null},
            "overridePolicy": "ask"
        }"#;
        let parsed_blank = parse_subagent_settings_json(blank_orch_raw);
        assert_eq!(
            parsed_blank.default_delegation,
            Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: Some("low".to_string()),
            })
        );
        assert_eq!(parsed_blank.default_orchestrator, None);

        let unknown_provider_orch_raw = r#"{
            "stack": [{"provider":"antigravity","model":"gemini-4-hydrogen","effort":"low","enabled":true}],
            "defaultDelegation": {"provider":"antigravity","model":"gemini-4-hydrogen","effort":"low"},
            "defaultOrchestrator": {"provider":"unknown-provider","model":"foo","effort":null},
            "overridePolicy": "ask"
        }"#;
        let parsed_unknown = parse_subagent_settings_json(unknown_provider_orch_raw);
        assert_eq!(
            parsed_unknown.default_delegation,
            Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: Some("low".to_string()),
            })
        );
        assert_eq!(parsed_unknown.default_orchestrator, None);

        let corrupt_delegation_raw = r#"{
            "stack": [{"provider":"antigravity","model":"gemini-4-hydrogen","effort":"low","enabled":true}],
            "defaultDelegation": {"provider":"grok","model":"missing-model","effort":"low"},
            "defaultOrchestrator": {"provider":"antigravity","model":"gemini-4-neon","effort":"high"},
            "overridePolicy": "ask"
        }"#;
        let parsed_corrupt_delegation = parse_subagent_settings_json(corrupt_delegation_raw);
        assert_eq!(parsed_corrupt_delegation.default_delegation, None);
        assert_eq!(
            parsed_corrupt_delegation.default_orchestrator,
            Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-neon".to_string(),
                effort: Some("high".to_string()),
            })
        );
    }

    #[test]
    fn resolve_browser_selection_defaults_prefers_browser_delegation_then_lightweight_stack_then_explicit_model() {
        let with_browser_pref = normalize_settings(SubagentSettings {
            stack: vec![
                SubagentStackEntry {
                    provider: "claude".to_string(),
                    model: "claude-sonnet-4-6".to_string(),
                    effort: Some("high".to_string()),
                    enabled: true,
                },
                SubagentStackEntry {
                    provider: "antigravity".to_string(),
                    model: "gemini-3-flash".to_string(),
                    effort: Some("low".to_string()),
                    enabled: true,
                },
            ],
            default_delegation: Some(DefaultDelegation {
                provider: "claude".to_string(),
                model: "claude-sonnet-4-6".to_string(),
                effort: Some("high".to_string()),
            }),
            default_orchestrator: None,
            browser_delegation: Some(DefaultDelegation {
                provider: "claude".to_string(),
                model: "claude-haiku-4-5".to_string(),
                effort: Some("low".to_string()),
            }),
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        })
        .unwrap();

        let (p, m, e) = with_browser_pref.resolve_browser_selection_defaults(None, None, None);
        assert_eq!(p.as_deref(), Some("claude"));
        assert_eq!(m.as_deref(), Some("claude-haiku-4-5"));
        assert_eq!(e.as_deref(), Some("low"));

        // Explicit --model always wins over browser_delegation
        let (ep, em, _ee) = with_browser_pref.resolve_browser_selection_defaults(
            Some("claude"),
            Some("claude-sonnet-4-6"),
            None,
        );
        assert_eq!(ep.as_deref(), Some("claude"));
        assert_eq!(em.as_deref(), Some("claude-sonnet-4-6"));

        // Without explicit browser_delegation, picks the enabled lightweight model from stack
        let mut stack_only = with_browser_pref;
        stack_only.browser_delegation = None;
        let (lp, lm, le) = stack_only.resolve_browser_selection_defaults(None, None, None);
        assert_eq!(lp.as_deref(), Some("antigravity"));
        assert_eq!(lm.as_deref(), Some("gemini-3-flash"));
        assert_eq!(le.as_deref(), Some("low"));

        // Recognizes `hydrogen` / `nano` and prefers configured lightweight default_delegation
        // over another lightweight model sitting earlier in the stack.
        assert!(is_lightweight_model_id("gemini-4-hydrogen"));
        assert!(is_lightweight_model_id("gemini-4-nano"));
        let hydrogen_default = normalize_settings(SubagentSettings {
            stack: vec![
                SubagentStackEntry {
                    provider: "grok".to_string(),
                    model: "grok-4.7-build-fast".to_string(),
                    effort: Some("low".to_string()),
                    enabled: true,
                },
                SubagentStackEntry {
                    provider: "antigravity".to_string(),
                    model: "gemini-4-hydrogen".to_string(),
                    effort: Some("low".to_string()),
                    enabled: true,
                },
            ],
            default_delegation: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: Some("low".to_string()),
            }),
            default_orchestrator: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-neon".to_string(),
                effort: Some("high".to_string()),
            }),
            browser_delegation: None,
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        })
        .unwrap();
        let (hp, hm, he) = hydrogen_default.resolve_browser_selection_defaults(None, None, None);
        assert_eq!(hp.as_deref(), Some("antigravity"));
        assert_eq!(hm.as_deref(), Some("gemini-4-hydrogen"));
        assert_eq!(he.as_deref(), Some("low"));
    }

    #[test]
    fn resolve_role_selection_defaults_and_list_roles_honor_tiers_overrides_and_builtins() {
        let settings = normalize_settings(SubagentSettings {
            stack: vec![
                SubagentStackEntry {
                    provider: "claude".to_string(),
                    model: "claude-sonnet-4-6".to_string(),
                    effort: Some("high".to_string()),
                    enabled: true,
                },
                SubagentStackEntry {
                    provider: "antigravity".to_string(),
                    model: "gemini-4-hydrogen".to_string(),
                    effort: Some("high".to_string()),
                    enabled: true,
                },
            ],
            default_delegation: Some(DefaultDelegation {
                provider: "claude".to_string(),
                model: "claude-sonnet-4-6".to_string(),
                effort: None,
            }),
            default_orchestrator: None,
            browser_delegation: None,
            override_policy: OverridePolicy::Ask,
            default_access_mode: None,
        })
        .unwrap();

        // Lightweight roles (`tracker`, `watcher`) prefer enabled lightweight stack model + "low" effort.
        for role in ["tracker", "watcher"] {
            let (p, m, e) = settings.resolve_role_selection_defaults(Some(role), None, None, None);
            assert_eq!(p.as_deref(), Some("antigravity"), "role={role}");
            assert_eq!(m.as_deref(), Some("gemini-4-hydrogen"), "role={role}");
            assert_eq!(e.as_deref(), Some("low"), "role={role}");
        }

        // `scout` uses browser tier + "low" effort.
        let (sp, sm, se) = settings.resolve_role_selection_defaults(Some("scout"), None, None, None);
        assert_eq!(sp.as_deref(), Some("antigravity"));
        assert_eq!(sm.as_deref(), Some("gemini-4-hydrogen"));
        assert_eq!(se.as_deref(), Some("low"));

        // Standard roles (`hunter`, `sentinel`) inherit thread default and fill "medium" when effort is None.
        for role in ["hunter", "sentinel"] {
            let (p, m, e) = settings.resolve_role_selection_defaults(Some(role), None, None, None);
            assert_eq!(p.as_deref(), Some("claude"), "role={role}");
            assert_eq!(m.as_deref(), Some("claude-sonnet-4-6"), "role={role}");
            assert_eq!(e.as_deref(), Some("medium"), "role={role}");
        }

        // Explicit --model and --effort overrides are always respected.
        let (op, om, oe) = settings.resolve_role_selection_defaults(
            Some("tracker"),
            Some("claude"),
            Some("claude-sonnet-4-6"),
            Some("high"),
        );
        assert_eq!(op.as_deref(), Some("claude"));
        assert_eq!(om.as_deref(), Some("claude-sonnet-4-6"));
        assert_eq!(oe.as_deref(), Some("high"));

        // `list_roles` includes built-ins with scope "builtin" and avoids duplicating file overrides.
        let ws = temp_root("list-roles-builtin");
        save_role_in_roots(
            &ws,
            Some(&ws),
            SaveSubagentRoleInput {
                scope: "workspace".to_string(),
                slug: "tracker".to_string(),
                command: "auto".to_string(),
                description: Some("Workspace tracker override".to_string()),
                provider: None,
                model: None,
                effort: Some("medium".to_string()),
                workspace: None,
                default_node_id: None,
                body: "Custom workspace tracker.".to_string(),
            },
        )
        .unwrap();
        let listed = list_roles(Some(&ws));
        let tracker_entries: Vec<_> = listed.iter().filter(|r| r.slug == "tracker").collect();
        assert_eq!(tracker_entries.len(), 1);
        assert_eq!(tracker_entries[0].scope, "workspace");
        assert!(listed.iter().any(|r| r.slug == "sentinel" && r.scope == "builtin"));
        assert!(listed.iter().any(|r| r.slug == "watcher" && r.scope == "builtin"));
        assert_eq!(
            listed.iter().filter(|r| r.scope == "builtin").count(),
            15,
            "15 remaining builtins when 1 builtin slug is overridden in workspace"
        );
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn default_access_mode_defaults_to_full_access_and_roundtrips_via_sqlite() {
        let def = SubagentSettings::default();
        assert_eq!(def.effective_default_access_mode(), "fullAccess");

        // Legacy JSON without `defaultAccessMode` deserializes cleanly and resolves to `fullAccess`.
        let legacy = parse_subagent_settings_json(r#"{"stack":[],"overridePolicy":"ask"}"#);
        assert_eq!(legacy.default_access_mode, None);
        assert_eq!(legacy.effective_default_access_mode(), "fullAccess");

        // Invalid `defaultAccessMode` is rejected on explicit save.
        let invalid = normalize_settings(SubagentSettings {
            default_access_mode: Some("superRoot".to_string()),
            ..SubagentSettings::default()
        });
        assert!(invalid.is_err());

        // Aliases normalize and round-trip cleanly in SQLite.
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
            [],
        )
        .unwrap();
        for (raw, expected) in [
            ("full_access", "fullAccess"),
            ("accept-edits", "acceptEdits"),
            ("read-only", "readOnly"),
        ] {
            let saved = save_subagent_settings_in_db(
                &conn,
                SubagentSettings {
                    default_access_mode: Some(raw.to_string()),
                    ..SubagentSettings::default()
                },
            )
            .unwrap();
            assert_eq!(saved.default_access_mode.as_deref(), Some(expected));
            assert_eq!(saved.effective_default_access_mode(), expected);
            let loaded = get_subagent_settings_from_db(&conn);
            assert_eq!(loaded.effective_default_access_mode(), expected);
        }
    }

    #[test]
    fn resolve_role_selection_defaults_preserves_high_and_xhigh_effort_instead_of_dropping() {
        let settings = normalize_settings(SubagentSettings {
            stack: vec![SubagentStackEntry {
                provider: "antigravity".to_string(),
                model: "gemini-4-neon".to_string(),
                effort: Some("xhigh".to_string()),
                enabled: true,
            }],
            default_delegation: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-neon".to_string(),
                effort: Some("xhigh".to_string()),
            }),
            default_orchestrator: None,
            browser_delegation: Some(DefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: Some("xhigh".to_string()),
            }),
            override_policy: OverridePolicy::Allow,
            default_access_mode: Some("fullAccess".to_string()),
        })
        .unwrap();

        let (_, _, hunter_effort) =
            settings.resolve_role_selection_defaults(Some("hunter"), None, None, None);
        assert_eq!(
            hunter_effort.as_deref(),
            Some("xhigh"),
            "standard role should preserve configured xhigh effort instead of downgrading to medium"
        );

        let (_, _, browser_effort) =
            settings.resolve_role_selection_defaults(Some("browser"), None, None, None);
        assert_eq!(
            browser_effort.as_deref(),
            Some("high"),
            "browser role should clamp configured xhigh to high instead of dropping to low"
        );
    }
}
