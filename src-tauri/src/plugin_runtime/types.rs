//! Shared contracts and data types for Kite Code's extensible plugin runtime.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PluginSourceKind {
    Workspace,
    GlobalKite,
    SharedSystem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PluginManifestFormat {
    Native,
    Claude,
    Cursor,
    GeminiExtension,
    LegacyManifest,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarUiView {
    pub title: String,
    pub path: String,
    pub entrypoint: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SidecarRestartPolicy {
    Always,
    #[default]
    OnFailure,
    Never,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarSpec {
    pub id: String,
    pub namespaced_id: String,
    pub plugin_id: String,
    pub plugin_name: String,
    pub display_name: String,
    pub description: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub builtin: Option<String>,
    pub restart_policy: SidecarRestartPolicy,
    pub has_web_ui: bool,
    pub views: Vec<SidecarUiView>,
    pub working_dir: PathBuf,
    pub plugin_root: PathBuf,
    pub plugin_data: PathBuf,
    pub allows_user_interactions: bool,
    #[serde(default)]
    pub feature_flags: BTreeMap<String, bool>,
    #[serde(default)]
    pub inject_host_app_data_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "transport", rename_all = "camelCase")]
pub enum PluginMcpTransport {
    Stdio {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    Http {
        url: String,
        headers: BTreeMap<String, String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginConfigFieldSchema {
    pub key: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub secret: bool,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginConfigFieldStatusDto {
    pub key: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    pub secret: bool,
    pub required: bool,
    pub is_set: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginConfigSaveResultDto {
    pub fields: Vec<PluginConfigFieldStatusDto>,
    pub plugins: Vec<PluginRecordDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMcpTestResultDto {
    pub server_id: String,
    pub server_name: String,
    pub transport: String,
    pub ok: bool,
    pub tool_count: usize,
    pub tool_names: Vec<String>,
    pub latency_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMcpServer {
    pub id: String,
    pub server_name: String,
    pub plugin_id: String,
    pub config: PluginMcpTransport,
    #[serde(default)]
    pub needs_config: bool,
    #[serde(default)]
    pub reserved_builtin: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSkillInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub path: PathBuf,
    pub disable_model_invocation: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginRuleInfo {
    pub name: String,
    pub path: PathBuf,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAgentProfileInfo {
    pub slug: String,
    pub name: String,
    pub description: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub workspace: Option<String>,
    pub body: String,
    pub path: PathBuf,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginCapabilities {
    #[serde(default)]
    pub reserved_builtin_mcp: bool,
    #[serde(default)]
    pub sidecar_flags: BTreeMap<String, bool>,
    #[serde(default)]
    pub host_app_data_env: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredPlugin {
    pub dir_id: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub version: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    pub repository: Option<String>,
    pub license: Option<String>,
    pub keywords: Vec<String>,
    pub suggested_prompts: Vec<String>,
    pub logo_data_uri: Option<String>,
    pub source: PluginSourceKind,
    pub format: PluginManifestFormat,
    pub root_path: PathBuf,
    pub data_path: PathBuf,
    pub enabled: bool,
    pub manifest_disabled: bool,
    pub can_uninstall: bool,
    pub has_hooks: bool,
    pub hooks_path: Option<PathBuf>,
    pub sidecars: Vec<SidecarSpec>,
    pub mcp_servers: Vec<PluginMcpServer>,
    pub skills: Vec<PluginSkillInfo>,
    pub rules: Vec<PluginRuleInfo>,
    pub agents: Vec<PluginAgentProfileInfo>,
    #[serde(default)]
    pub config_schema: Vec<PluginConfigFieldSchema>,
    #[serde(default)]
    pub missing_required_config: Vec<String>,
    #[serde(default)]
    pub capabilities: PluginCapabilities,
    #[serde(default)]
    pub ui_contributions: Vec<PluginUiContribution>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginRuntimeSettings {
    #[serde(default)]
    pub enable_shared_system_roots: bool,
    #[serde(default)]
    pub extra_plugin_dirs: Vec<String>,
    #[serde(default)]
    pub auto_start_ui_sidecars: bool,
}

impl Default for PluginRuntimeSettings {
    fn default() -> Self {
        Self {
            enable_shared_system_roots: false,
            extra_plugin_dirs: Vec::new(),
            auto_start_ui_sidecars: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KiteCoreModuleDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub always_active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SidecarAvailabilityStatus {
    Active,
    PluginDisabled,
    SharedRootsDisabled,
    NotInstalled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarAvailabilityDto {
    pub requested_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_namespaced_id: Option<String>,
    pub status: SidecarAvailabilityStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidecar_display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<PluginSourceKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_path: Option<String>,
    pub shared_roots_enabled: bool,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedRootPluginPreviewDto {
    pub dir_id: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub root_path: String,
    pub sidecar_count: usize,
    pub mcp_server_count: usize,
    pub skill_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SidecarStateKind {
    #[default]
    Stopped,
    Starting,
    Running,
    Unhealthy,
    Crashed,
    Stopping,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatusSnapshot {
    pub namespaced_id: String,
    pub sidecar_id: String,
    pub plugin_id: String,
    pub plugin_name: String,
    pub display_name: String,
    pub description: String,
    pub has_web_ui: bool,
    pub views: Vec<SidecarUiView>,
    pub state: SidecarStateKind,
    pub pid: Option<u32>,
    pub upstream_port: Option<u16>,
    pub proxy_port: Option<u16>,
    pub proxy_url: Option<String>,
    pub entry_url: Option<String>,
    pub log_path: String,
    pub restart_count: u32,
    pub last_error: Option<String>,
    pub started_at_ms: Option<i64>,
    pub builtin: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSkillSummaryDto {
    pub id: String,
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMcpSummaryDto {
    pub id: String,
    pub server_name: String,
    pub transport: String,
    #[serde(default)]
    pub needs_config: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginRecordDto {
    pub dir_id: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub version: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    pub repository: Option<String>,
    pub license: Option<String>,
    pub keywords: Vec<String>,
    pub suggested_prompts: Vec<String>,
    pub logo_data_uri: Option<String>,
    pub source: PluginSourceKind,
    pub format: PluginManifestFormat,
    pub root_path: String,
    pub enabled: bool,
    pub can_uninstall: bool,
    pub has_hooks: bool,
    pub skills: Vec<PluginSkillSummaryDto>,
    pub rule_names: Vec<String>,
    pub agent_slugs: Vec<String>,
    pub mcp_servers: Vec<PluginMcpSummaryDto>,
    pub sidecars: Vec<SidecarStatusSnapshot>,
    #[serde(default)]
    pub config_schema: Vec<PluginConfigFieldSchema>,
    #[serde(default)]
    pub missing_required_config: Vec<String>,
    #[serde(default)]
    pub ui_contributions: Vec<PluginUiContribution>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PluginUiContributionKind {
    SidecarView,
    McpApp,
    Overlay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PluginUiPlacement {
    RightDock,
    BottomDrawer,
    OverlayDialog,
    OverlayPopup,
    LayoutSurface,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginUiContribution {
    pub id: String,
    pub title: String,
    pub kind: PluginUiContributionKind,
    pub target: String,
    pub placement: PluginUiPlacement,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay_width_px: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay_height_px: Option<u32>,
    #[serde(default)]
    pub palette_keywords: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginAuditRiskLevel {
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAuditFindingDto {
    pub category: String,
    pub severity: PluginAuditRiskLevel,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAuditSummaryDto {
    pub plugin_id: String,
    pub display_name: String,
    pub risk_level: PluginAuditRiskLevel,
    pub runs_commands: Vec<String>,
    pub network_endpoints: Vec<String>,
    pub env_var_keys: Vec<String>,
    pub redacted_env_preview: BTreeMap<String, String>,
    pub sidecar_count: usize,
    pub mcp_server_count: usize,
    pub skill_count: usize,
    pub has_hooks: bool,
    pub ui_contribution_count: usize,
    pub findings: Vec<PluginAuditFindingDto>,
}
