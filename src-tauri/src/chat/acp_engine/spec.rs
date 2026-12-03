//! Declarative ACP launch specifications, permission maps, auth facts, and model discovery.

use crate::chat::drivers::{parse_version, Version};

use super::dialect::AcpDialectId;

/// Maps Kite's canonical permission modes (`default`, `readOnly`, `acceptEdits`,
/// `auto`, `fullAccess`, `dontAsk`) onto provider-native CLI or session mode tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpPermissionModeMap {
    pub default: Option<&'static str>,
    pub plan: Option<&'static str>,
    pub accept_edits: Option<&'static str>,
    pub auto: Option<&'static str>,
    pub full_access: Option<&'static str>,
    pub dont_ask: Option<&'static str>,
}

impl AcpPermissionModeMap {
    pub const fn empty() -> Self {
        Self {
            default: None,
            plan: None,
            accept_edits: None,
            auto: None,
            full_access: None,
            dont_ask: None,
        }
    }

    pub const fn code_and_plan() -> Self {
        Self {
            default: Some("code"),
            plan: Some("plan"),
            accept_edits: Some("code"),
            auto: Some("code"),
            full_access: Some("code"),
            dont_ask: None,
        }
    }

    /// Resolves a stored or UI permission mode token onto the provider's mode string,
    /// falling back to `self.default` when unspecified or unrecognized.
    pub fn resolve(&self, kite_mode: Option<&str>) -> Option<&'static str> {
        let Some(raw) = kite_mode.map(str::trim).filter(|s| !s.is_empty()) else {
            return self.default;
        };
        match raw.to_ascii_lowercase().as_str() {
            "default" | "supervised" | "ask" => self.default,
            "readonly" | "read_only" | "read-only" | "plan" => self.plan.or(self.default),
            "acceptedits" | "accept_edits" | "accept-edits" => self.accept_edits.or(self.default),
            "auto" => self.auto.or(self.full_access).or(self.default),
            "fullaccess" | "full_access" | "full-access" | "bypasspermissions"
            | "bypass_permissions" | "yolo" => self.full_access.or(self.auto).or(self.default),
            "dontask" | "dont_ask" | "dont-ask" => self.dont_ask.or(self.default),
            _ => self.default,
        }
    }

    /// Resolves a permission mode token strictly without falling back to `self.default`.
    pub fn resolve_strict(&self, kite_mode: &str) -> Option<&'static str> {
        let raw = kite_mode.trim();
        if raw.is_empty() {
            return None;
        }
        match raw.to_ascii_lowercase().as_str() {
            "default" | "supervised" | "ask" => self.default,
            "readonly" | "read_only" | "read-only" | "plan" => self.plan,
            "acceptedits" | "accept_edits" | "accept-edits" => self.accept_edits,
            "auto" => self.auto,
            "fullaccess" | "full_access" | "full-access" | "bypasspermissions"
            | "bypass_permissions" | "yolo" => self.full_access,
            "dontask" | "dont_ask" | "dont-ask" => self.dont_ask,
            _ => None,
        }
    }
}

/// How an ACP provider advertises or discovers available models.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcpModelSource {
    AcpSessionConfig,
    CliSubcommand,
    StaticAndSession,
}

/// Declarative metadata for model, effort, and mode configuration on an ACP session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpModelDiscovery {
    pub source: AcpModelSource,
    pub config_option_id: &'static str,
    pub effort_config_option_id: Option<&'static str>,
    pub mode_config_option_id: Option<&'static str>,
    /// Some agents (for example `grok`) require `{ "value": "<val>" }` instead of `"<val>"`
    /// in `session/set_config_option`.
    pub wrapped_config_value: bool,
    pub list_models_args: &'static [&'static str],
}

impl AcpModelDiscovery {
    pub const fn default_acp() -> Self {
        Self {
            source: AcpModelSource::AcpSessionConfig,
            config_option_id: "model",
            effort_config_option_id: None,
            mode_config_option_id: Some("mode"),
            wrapped_config_value: false,
            list_models_args: &[],
        }
    }
}

/// Declarative authentication and account-home isolation facts for an ACP provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpAuthSpec {
    pub account_home_var: &'static str,
    pub account_home_var_unix: Option<&'static str>,
    pub login_command: Option<&'static str>,
    pub api_key_env_vars: &'static [&'static str],
    pub recovery_hint: &'static str,
}

/// Complete declarative launch and protocol specification for one ACP provider CLI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpLaunchSpec {
    pub id: &'static str,
    pub display_name: &'static str,
    pub command: &'static str,
    pub acp_args: &'static [&'static str],
    pub permission_mode_flag: Option<&'static str>,
    pub permission_flag_before_acp_args: bool,
    pub permission_modes: AcpPermissionModeMap,
    pub env: &'static [(&'static str, &'static str)],
    pub env_to_strip: &'static [&'static str],
    pub version_args: &'static [&'static str],
    pub min_version: Option<&'static str>,
    pub account_home_var: &'static str,
    pub auth_recovery: &'static str,
    pub multiplex: bool,
    pub dialect: AcpDialectId,
    pub supports_session_mode: bool,
    pub auth: AcpAuthSpec,
    pub models: AcpModelDiscovery,
}

impl AcpLaunchSpec {
    /// Builds CLI argv for spawning this ACP agent with an optional Kite permission mode.
    pub fn build_args(&self, permission_mode: Option<&str>) -> Vec<String> {
        let mut args = Vec::with_capacity(self.acp_args.len() + 2);
        let perm_pair = self.permission_mode_flag.and_then(|flag| {
            self.permission_modes
                .resolve(permission_mode)
                .map(|val| (flag, val))
        });

        if self.permission_flag_before_acp_args {
            if let Some((flag, val)) = perm_pair {
                args.push(flag.to_string());
                args.push(val.to_string());
            }
        }

        for arg in self.acp_args {
            args.push((*arg).to_string());
        }

        if !self.permission_flag_before_acp_args {
            if let Some((flag, val)) = perm_pair {
                args.push(flag.to_string());
                args.push(val.to_string());
            }
        }

        args
    }

    /// Combines spec-level environment variables with caller overrides and removes
    /// any keys listed in `env_to_strip` (case-insensitively).
    pub fn build_env(&self, caller_env: &[(String, String)]) -> Vec<(String, String)> {
        let mut merged: Vec<(String, String)> = Vec::with_capacity(self.env.len() + caller_env.len());

        let upsert = |list: &mut Vec<(String, String)>, key: String, val: String| {
            let trimmed = key.trim();
            if trimmed.is_empty() {
                return;
            }
            if let Some(existing) = list
                .iter_mut()
                .find(|(existing_k, _)| existing_k.eq_ignore_ascii_case(trimmed))
            {
                existing.1 = val;
            } else {
                list.push((trimmed.to_string(), val));
            }
        };

        for (k, v) in self.env {
            upsert(&mut merged, (*k).to_string(), (*v).to_string());
        }
        for (k, v) in caller_env {
            upsert(&mut merged, k.clone(), v.clone());
        }

        merged.retain(|(k, _)| {
            !self
                .env_to_strip
                .iter()
                .any(|blocked| k.eq_ignore_ascii_case(blocked))
        });

        merged
    }

    /// Returns the account home environment variable appropriate for the current OS.
    pub fn effective_account_home_var(&self) -> &'static str {
        if cfg!(unix) {
            self.auth.account_home_var_unix.unwrap_or(self.account_home_var)
        } else {
            self.account_home_var
        }
    }

    /// Parses `min_version` into a comparable [`Version`] if declared.
    pub fn min_semver(&self) -> Option<Version> {
        self.min_version.and_then(parse_version)
    }
}
