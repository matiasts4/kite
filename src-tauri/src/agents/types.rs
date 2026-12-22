pub use crate::persist::{
    default_argos_primary_agent, is_argos_primary_agent_id, ARGOS_PRIMARY_AGENT_ID,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub const CANONICAL_TOOL_FAMILIES: &[&str] = &[
    "thread",
    "memory",
    "routine",
    "campaign",
    "subagents",
    "teammate",
    "tasks",
    "ctx",
    "diff",
    "browser",
    "android",
    "filesystem_write",
    "shell",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgePackConfig {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default, alias = "root")]
    pub root_path: String,
    #[serde(default)]
    pub globs: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

pub(super) fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAutonomyConfig {
    #[serde(default)]
    pub tool_policies: BTreeMap<String, String>,
    #[serde(default)]
    pub max_turns_per_run: Option<u32>,
    #[serde(default)]
    pub max_duration_secs: Option<u64>,
    #[serde(default)]
    pub failover_engines: Vec<String>,
    #[serde(default)]
    pub knowledge_packs: Vec<KnowledgePackConfig>,
    #[serde(default)]
    pub sensitive_path_rules: Vec<String>,
    #[serde(default)]
    pub memory_write_approval: Option<bool>,
    #[serde(default)]
    pub continuous_evolution_enabled: Option<bool>,
    #[serde(default = "default_true")]
    pub git_steward_thread_handoff: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trust_ladder: Option<crate::autonomy_guard::TrustLadderState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_policy: Option<crate::autonomy_guard::HardBudgetPolicy>,
}

impl Default for AgentAutonomyConfig {
    fn default() -> Self {
        Self {
            tool_policies: BTreeMap::new(),
            max_turns_per_run: None,
            max_duration_secs: None,
            failover_engines: Vec::new(),
            knowledge_packs: Vec::new(),
            sensitive_path_rules: Vec::new(),
            memory_write_approval: None,
            continuous_evolution_enabled: None,
            git_steward_thread_handoff: true,
            trust_ladder: None,
            budget_policy: None,
        }
    }
}

pub(super) const TEAMMATE_ENGINES: &[&str] = &[
    "claude-code",
    "codex",
    "cursor",
    "gemini",
    "github-copilot",
    "droid",
    "open-code",
    "opencode2",
    "deep-seek",
    "grok",
    "kimi",
    "kiro",
    "cline",
    "goose",
    "qwen-code",
    "hermes",
    "aug",
    "devin",
    "omp",
    "kilo",
    "mimo-code",
    "codebuddy",
    "pi",
    "amp",
    "antigravity",
    "gentle-shell",
    "qoder",
    "aider",
    "muse",
];

#[derive(Default)]
pub(super) struct CreateAgentOptions {
    pub(super) avatar: Option<String>,
    pub(super) memory_budget: Option<i64>,
    pub(super) reflection_mode: Option<String>,
    pub(super) allow_agent_scheduling: Option<bool>,
    pub(super) allow_agent_messaging: Option<bool>,
    pub(super) default_model: Option<String>,
    pub(super) default_mode: Option<String>,
    pub(super) default_plan: Option<bool>,
    pub(super) default_provider_options: Vec<Value>,
    pub(super) place_display_names: Vec<String>,
    pub(super) disabled_plugin_ids: Vec<String>,
    pub(super) linked_skill_refs: Vec<String>,
    pub(super) proactive_posture: Option<String>,
    pub(super) template_id: Option<String>,
    pub(super) template_version: Option<u32>,
    pub(super) reconciled_contract_version: Option<u32>,
    pub(super) autonomy_patch: Option<Value>,
}

pub const DEFAULT_RAIL_CONVERSATIONS_LIMIT: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAuditLogEntry {
    pub id: String,
    pub agent_id: String,
    pub thread_id: Option<String>,
    pub tool_name: String,
    pub tool_family: String,
    pub verdict: String,
    pub reason: Option<String>,
    pub duration_ms: i64,
    pub skill_event: Option<String>,
    pub created_at_unix_ms: i64,
}
