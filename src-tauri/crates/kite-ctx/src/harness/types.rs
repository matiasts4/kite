//! Core data types for the Kite Multi-Host Harness Manager (`kite-ctx::harness`).

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::economy_config::EconomyConfig;
use crate::error::{CtxError, Result};

/// Supported coding-agent host environments managed by the Kite Harness Manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessHost {
    Antigravity,
    Claude,
    OpenCode,
    Cursor,
    Codex,
    Gemini,
    Copilot,
    Grok,
}

impl HarnessHost {
    pub const ALL: &'static [Self] = &[
        Self::Antigravity,
        Self::Claude,
        Self::OpenCode,
        Self::Cursor,
        Self::Codex,
        Self::Gemini,
        Self::Copilot,
        Self::Grok,
    ];

    pub fn all() -> &'static [Self] {
        Self::ALL
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "antigravity" | "agy" => Ok(Self::Antigravity),
            "claude" | "claude-code" | "claude_code" => Ok(Self::Claude),
            "opencode" | "open-code" | "open_code" => Ok(Self::OpenCode),
            "cursor" => Ok(Self::Cursor),
            "codex" => Ok(Self::Codex),
            "gemini" | "gemini-cli" | "gemini_cli" => Ok(Self::Gemini),
            "copilot" | "copilot-cli" | "github-copilot" | "github_copilot" => Ok(Self::Copilot),
            "grok" => Ok(Self::Grok),
            other => Err(CtxError::InvalidInput(format!(
                "unknown harness host '{other}' (expected antigravity|claude|opencode|cursor|codex|gemini|copilot|grok)"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Antigravity => "antigravity",
            Self::Claude => "claude",
            Self::OpenCode => "opencode",
            Self::Cursor => "cursor",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Copilot => "copilot",
            Self::Grok => "grok",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Antigravity => "Antigravity",
            Self::Claude => "Claude Code",
            Self::OpenCode => "OpenCode",
            Self::Cursor => "Cursor",
            Self::Codex => "Codex",
            Self::Gemini => "Gemini CLI",
            Self::Copilot => "Copilot CLI",
            Self::Grok => "Grok",
        }
    }
}

impl fmt::Display for HarnessHost {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for HarnessHost {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        Self::parse(s)
    }
}

/// Configurable surface managed on each host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessComponent {
    MemoryMcp,
    AlwaysOnRules,
    Hooks,
    PermissionGuardrails,
}

impl HarnessComponent {
    pub const ALL: &'static [Self] = &[
        Self::MemoryMcp,
        Self::AlwaysOnRules,
        Self::Hooks,
        Self::PermissionGuardrails,
    ];

    pub const DEFAULT_SET: &'static [Self] = &[Self::MemoryMcp, Self::AlwaysOnRules, Self::Hooks];

    pub fn all() -> &'static [Self] {
        Self::ALL
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "memory_mcp" | "memory-mcp" | "mcp" | "memory" => Ok(Self::MemoryMcp),
            "always_on_rules" | "always-on-rules" | "rules" => Ok(Self::AlwaysOnRules),
            "hooks" | "hook" => Ok(Self::Hooks),
            "permission_guardrails" | "permission-guardrails" | "guardrails" | "permissions" => {
                Ok(Self::PermissionGuardrails)
            }
            other => Err(CtxError::InvalidInput(format!(
                "unknown harness component '{other}' (expected memory_mcp|always_on_rules|hooks|permission_guardrails)"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::MemoryMcp => "memory_mcp",
            Self::AlwaysOnRules => "always_on_rules",
            Self::Hooks => "hooks",
            Self::PermissionGuardrails => "permission_guardrails",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::MemoryMcp => "Kite Unified Memory MCP",
            Self::AlwaysOnRules => "Budget-Safe Always-On Rules",
            Self::Hooks => "Fail-Open Lifecycle Hooks",
            Self::PermissionGuardrails => "Sensitive-File Permission Guardrails",
        }
    }
}

impl fmt::Display for HarnessComponent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for HarnessComponent {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        Self::parse(s)
    }
}

/// Coordinated harness and context-economy operating profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HarnessProfile {
    Economic,
    #[default]
    Balanced,
    #[serde(alias = "deep-audit")]
    DeepAudit,
}

impl HarnessProfile {
    pub const ALL: &'static [Self] = &[Self::Economic, Self::Balanced, Self::DeepAudit];

    pub fn all() -> &'static [Self] {
        Self::ALL
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "economic" | "eco" | "frugal" => Ok(Self::Economic),
            "balanced" | "default" => Ok(Self::Balanced),
            "deep-audit" | "deep_audit" | "deepaudit" | "audit" => Ok(Self::DeepAudit),
            other => Err(CtxError::InvalidInput(format!(
                "unknown harness profile '{other}' (expected economic|balanced|deep-audit)"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Economic => "economic",
            Self::Balanced => "balanced",
            Self::DeepAudit => "deep-audit",
        }
    }
}

impl fmt::Display for HarnessProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for HarnessProfile {
    type Err = CtxError;

    fn from_str(s: &str) -> Result<Self> {
        Self::parse(s)
    }
}

fn default_kite_bin() -> String {
    "kite".to_string()
}

/// Declarative options controlling harness planning and application.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessOptions {
    /// Target hosts; when empty, all installed hosts under `home` are auto-detected.
    pub hosts: Vec<HarnessHost>,
    /// Managed components; when empty, defaults to `[MemoryMcp, AlwaysOnRules, Hooks]`
    /// (plus `PermissionGuardrails` if `include_permission_guardrails` is true).
    pub components: Vec<HarnessComponent>,
    /// Coordinated profile preset.
    pub profile: HarnessProfile,
    /// When true, cleanly disables duplicate legacy external memory MCP entries and archives
    /// legacy conflicting memory/orchestrator rule files (backed up for lossless rollback).
    pub replace_external_memory: bool,
    /// When true, enables sensitive-file permission guardrails (`.env*`, `*.pem`, `*.key`, SSH keys).
    pub include_permission_guardrails: bool,
    /// Executable path or command name invoked for stdio MCP and fail-open hooks.
    #[serde(default = "default_kite_bin")]
    pub kite_bin: String,
    /// Optional Streamable-HTTP MCP endpoint URL (e.g. `http://127.0.0.1:<port>/mcp/memory`
    /// or a paired remote node endpoint). When `None`, stdio `kite ctx memory-mcp` is wired.
    pub memory_http_url: Option<String>,
    /// Optional bearer token paired with `memory_http_url`.
    pub memory_http_token: Option<String>,
}

impl Default for HarnessOptions {
    fn default() -> Self {
        Self {
            hosts: Vec::new(),
            components: Vec::new(),
            profile: HarnessProfile::Balanced,
            replace_external_memory: false,
            include_permission_guardrails: false,
            kite_bin: default_kite_bin(),
            memory_http_url: None,
            memory_http_token: None,
        }
    }
}

impl HarnessOptions {
    /// Resolve the active component list, deduplicated in canonical order.
    pub fn effective_components(&self) -> Vec<HarnessComponent> {
        let mut out = if self.components.is_empty() {
            HarnessComponent::DEFAULT_SET.to_vec()
        } else {
            self.components.clone()
        };
        if self.include_permission_guardrails
            && !out.contains(&HarnessComponent::PermissionGuardrails)
        {
            out.push(HarnessComponent::PermissionGuardrails);
        }
        let mut deduped = Vec::with_capacity(out.len());
        for comp in HarnessComponent::all() {
            if out.contains(comp) {
                deduped.push(*comp);
            }
        }
        deduped
    }

    /// Resolve a non-empty `kite_bin` string, defaulting to `"kite"`.
    pub fn effective_kite_bin(&self) -> &str {
        let trimmed = self.kite_bin.trim();
        if trimmed.is_empty() {
            "kite"
        } else {
            trimmed
        }
    }
}

/// Action kind emitted by the declarative planner for each target file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanActionKind {
    Create,
    Update,
    Disable,
    Skip,
}

/// Single planned file operation inside a [`HarnessPlan`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessPlanAction {
    pub host: HarnessHost,
    pub component: HarnessComponent,
    pub kind: PlanActionKind,
    pub path: String,
    pub summary: String,
    pub diff_preview: Option<String>,
    pub current_bytes: usize,
    pub desired_bytes: usize,
    /// Exact content to write (`None` when `kind == Disable` removes a backed-up file or `Skip`).
    #[serde(skip)]
    pub(crate) desired_content: Option<String>,
}

/// Per-file statistics inside a host's `always_on` rule budget.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleFileStat {
    pub path: String,
    pub bytes: usize,
    pub estimated_tokens: usize,
    pub managed_by_kite: bool,
}

/// Aggregate `always_on` rule budget telemetry for a single host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRuleBudget {
    pub host: HarnessHost,
    pub rule_dir: String,
    pub total_bytes: usize,
    pub estimated_tokens: usize,
    pub warning_threshold_bytes: usize,
    pub over_budget_threshold_bytes: usize,
    pub warning: bool,
    pub over_budget: bool,
    pub files: Vec<RuleFileStat>,
}

/// Read-only dry-run plan computed by [`crate::harness::planner::plan_harness`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessPlan {
    pub detected_hosts: Vec<HarnessHost>,
    pub target_hosts: Vec<HarnessHost>,
    pub profile: HarnessProfile,
    pub replace_external_memory: bool,
    pub actions: Vec<HarnessPlanAction>,
    pub rule_budgets: Vec<HostRuleBudget>,
    pub create_count: usize,
    pub update_count: usize,
    pub disable_count: usize,
    pub skip_count: usize,
    pub has_changes: bool,
    pub warnings: Vec<String>,
}

/// Single file snapshot record inside a [`BackupManifest`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFileEntry {
    pub index: usize,
    pub host: HarnessHost,
    pub action: PlanActionKind,
    pub target_path: String,
    pub backup_file: Option<String>,
    pub existed: bool,
    pub sha256_before: Option<String>,
    pub sha256_after: Option<String>,
}

/// Persistent manifest written atomically before any harness mutation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub backup_id: String,
    pub created_at: i64,
    pub home_dir: String,
    pub profile: HarnessProfile,
    pub replace_external_memory: bool,
    pub reason: String,
    pub files: Vec<BackupFileEntry>,
}

/// Outcome returned by [`crate::harness::backup::apply_harness`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    pub backup_id: Option<String>,
    pub applied_count: usize,
    pub created_count: usize,
    pub updated_count: usize,
    pub disabled_count: usize,
    pub skipped_count: usize,
    pub plan: HarnessPlan,
}

/// Outcome returned by [`crate::harness::backup::rollback_backup`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackReport {
    pub backup_id: String,
    pub restored_files: Vec<String>,
    pub removed_files: Vec<String>,
    pub skipped_files: Vec<String>,
}

/// Outcome returned by [`crate::harness::profiles::apply_harness_profile`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileApplyReport {
    pub profile: HarnessProfile,
    pub scope: String,
    pub updated_keys: Vec<(String, String)>,
    pub resolved_config: EconomyConfig,
    pub recommended_options: HarnessOptions,
}

/// Read-only inspection returned by [`crate::harness::cutover::preflight_external_memory_cutover`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutoverPreflight {
    pub db_path: Option<String>,
    pub db_exists: bool,
    pub db_bytes: u64,
    pub discovered_projects: Vec<String>,
    pub observation_count: usize,
    pub session_count: usize,
    pub relation_count: usize,
    pub prompt_count: usize,
    pub harness_plan: HarnessPlan,
    pub warnings: Vec<String>,
}

/// Outcome returned by [`crate::harness::cutover::execute_memory_cutover`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutoverReport {
    pub db_path: String,
    pub imported_projects: Vec<String>,
    pub imported_observations: usize,
    pub skipped_observations: usize,
    pub imported_sessions: usize,
    pub imported_relations: usize,
    pub redacted_count: usize,
    pub verified_observation_count: usize,
    pub backup_id: Option<String>,
    pub apply_report: ApplyReport,
}

/// Single diagnostic check inside a [`HarnessDoctorReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessDoctorCheck {
    pub name: String,
    pub status: String,
    pub latency_ms: u64,
    pub detail: String,
}

/// Read-only health report returned by [`crate::harness::doctor::run_harness_doctor`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessDoctorReport {
    pub ok: bool,
    pub detected_hosts: Vec<HarnessHost>,
    pub rule_budgets: Vec<HostRuleBudget>,
    pub checks: Vec<HarnessDoctorCheck>,
}
