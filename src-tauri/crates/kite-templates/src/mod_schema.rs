//! Strict data-only `KiteModManifest` (schemaVersion: 1 | 2) parser and security validator.

use crate::schema::{
    contains_unsafe_injection, is_valid_strict_slug, validate_preview_image_ref,
    validate_preview_image_sha256, validate_preview_images_map, validate_safe_text,
    DEFAULT_TEMPLATE_ID,
};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashSet};

pub const MOD_SCHEMA_VERSION: u32 = 1;
pub const MOD_SCHEMA_VERSION_V2: u32 = 2;
pub const SUPPORTED_MOD_SCHEMA_VERSIONS: &[u32] = &[MOD_SCHEMA_VERSION, MOD_SCHEMA_VERSION_V2];
pub const CURRENT_KITE_VERSION: &str = env!("CARGO_PKG_VERSION");

pub const MAX_MOD_MANIFEST_BYTES: usize = 64 * 1024;
pub const MAX_MOD_WIDGETS: usize = 12;
pub const MAX_MOD_TAGS: usize = 16;
pub const MAX_MOD_DATA_SOURCES: usize = 16;
pub const MAX_MOD_ALLOWED_REGIONS: usize = 16;
pub const MAX_MOD_ITEM_LIST_ITEMS: u8 = 8;
pub const MAX_MOD_TONE_RULES: usize = 8;
pub const MAX_MOD_CONFIG_FIELDS: usize = 16;
pub const MAX_MOD_CONFIG_OPTIONS: usize = 16;

pub const ALLOWED_MOD_DATA_KEYS: &[&str] = &[
    "workspace.name",
    "workspace.changedCount",
    "agents.totalCount",
    "agents.runningCount",
    "agents.needsYouCount",
    "threads.totalCount",
    "threads.activeTitle",
    "quotas.summaryPct",
    "quotas.statusTone",
    "quotas.activeLabel",
    "tasks.pendingCount",
    "tasks.inProgressCount",
    "tasks.completedCount",
    "session.elapsedLabel",
    "skills.totalCount",
];

pub const ALLOWED_MOD_DATA_SLICE_NAMESPACES: &[&str] = &[
    "quotas",
    "oddSpecs",
    "tasks",
    "skills",
    "git",
    "agents",
    "asks",
    "threads",
    "ports",
    "session",
    "workspace",
    "config",
    "mcp",
    "context",
];

pub const ALLOWED_MOD_ACTIONS: &[&str] = &[
    "panel.open:agents",
    "panel.open:diffs",
    "panel.open:files",
    "panel.open:tasks",
    "panel.open:quotas",
    "panel.open:skills",
    "panel.open:odd-tracker",
    "panel.open:project-roadmap",
    "panel.open:show",
    "panel.open:browser",
    "panel.open:terminal",
    "stage.open:command-center",
    "stage.open:plans-board",
    "stage.open:default",
    "settings.open:customizations",
];

const ALLOWED_PANEL_TARGETS: &[&str] = &[
    "agents",
    "diffs",
    "files",
    "tasks",
    "quotas",
    "skills",
    "odd-tracker",
    "project-roadmap",
    "show",
    "browser",
    "terminal",
];

const ALLOWED_STAGE_TARGETS: &[&str] = &["command-center", "plans-board", "default"];

const ALLOWED_HOST_COMMANDS: &[&str] = &[
    "verify.gate",
    "git.refresh",
    "quotas.refresh",
    "odd.rescan",
    "ports.refresh",
    "tasks.refresh",
    "diffs.refresh",
];

const FORBIDDEN_OBJECT_KEYS: &[&str] = &["__proto__", "constructor", "prototype"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModCategory {
    Telemetry,
    Workflow,
    Navigation,
    Extension,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModRuntimeKind {
    Declarative,
    SandboxedSidecar,
    SandboxedMcp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModIconName {
    Activity,
    Radar,
    GitDiff,
    Gauge,
    Sparkles,
    Timer,
    Layers,
    Puzzle,
    FolderGit,
    ListTodo,
    NotebookPen,
    Flame,
    Presentation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ModRegion {
    #[serde(rename = "right-dock")]
    RightDock,
    #[serde(rename = "bottom-drawer")]
    BottomDrawer,
    #[serde(rename = "sidebar")]
    Sidebar,
    #[serde(rename = "status-bar")]
    StatusBar,
    #[serde(rename = "sidebar.top-bar")]
    SidebarTopBar,
    #[serde(rename = "sidebar.mod-dock")]
    SidebarModDock,
    #[serde(rename = "sidebar.footer-slot")]
    SidebarFooterSlot,
    #[serde(rename = "thread-row.badge")]
    ThreadRowBadge,
    #[serde(rename = "workspace-row.badge")]
    WorkspaceRowBadge,
    #[serde(rename = "agent-row.badge")]
    AgentRowBadge,
    #[serde(rename = "composer.toolbar")]
    ComposerToolbar,
    #[serde(rename = "command-palette.commands")]
    CommandPaletteCommands,
    #[serde(rename = "titlebar.pill")]
    TitlebarPill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ModDataSource {
    #[serde(rename = "agents")]
    Agents,
    #[serde(rename = "subagents")]
    Subagents,
    #[serde(rename = "threads")]
    Threads,
    #[serde(rename = "quotas")]
    Quotas,
    #[serde(rename = "tasks")]
    Tasks,
    #[serde(rename = "diffs")]
    Diffs,
    #[serde(rename = "workspace")]
    Workspace,
    #[serde(rename = "skills")]
    Skills,
    #[serde(rename = "oddSpecs", alias = "odd-specs")]
    OddSpecs,
    #[serde(rename = "git")]
    Git,
    #[serde(rename = "asks")]
    Asks,
    #[serde(rename = "ports")]
    Ports,
    #[serde(rename = "session")]
    Session,
    #[serde(rename = "mcp")]
    Mcp,
    #[serde(rename = "context")]
    Context,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ModDataSliceKey {
    #[serde(rename = "quotas")]
    Quotas,
    #[serde(rename = "oddSpecs", alias = "odd-specs")]
    OddSpecs,
    #[serde(rename = "tasks")]
    Tasks,
    #[serde(rename = "skills")]
    Skills,
    #[serde(rename = "git")]
    Git,
    #[serde(rename = "agents")]
    Agents,
    #[serde(rename = "asks")]
    Asks,
    #[serde(rename = "threads")]
    Threads,
    #[serde(rename = "ports")]
    Ports,
    #[serde(rename = "session")]
    Session,
    #[serde(rename = "mcp")]
    Mcp,
    #[serde(rename = "context")]
    Context,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModWidgetKind {
    MetricRow,
    StatusPill,
    ProgressMeter,
    ItemList,
    ActionBar,
    Callout,
    KvGrid,
    Sparkline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModWidgetTone {
    Neutral,
    Accent,
    Ok,
    Warn,
    Danger,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModConditionOp {
    Gt,
    Gte,
    Lt,
    Lte,
    Eq,
    Neq,
    Truthy,
    Falsy,
    NonEmpty,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ModPrimitiveValue {
    Bool(bool),
    Integer(i64),
    Float(f64),
    String(String),
}

impl ModPrimitiveValue {
    fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Integer(n) => Some(*n as f64),
            Self::Float(f) if f.is_finite() => Some(*f),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModShowWhenRule {
    pub key: String,
    pub op: ModConditionOp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<ModPrimitiveValue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModToneRule {
    pub when: ModShowWhenRule,
    pub tone: ModWidgetTone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ModIntentKind {
    #[serde(rename = "panel.open")]
    PanelOpen,
    #[serde(rename = "stage.open")]
    StageOpen,
    #[serde(rename = "settings.open")]
    SettingsOpen,
    #[serde(rename = "prompt.insert")]
    PromptInsert,
    #[serde(rename = "file.open")]
    FileOpen,
    #[serde(rename = "thread.focus")]
    ThreadFocus,
    #[serde(rename = "agent.focus")]
    AgentFocus,
    #[serde(rename = "approval.resolve")]
    ApprovalResolve,
    #[serde(rename = "mod.openDock")]
    ModOpenDock,
    #[serde(rename = "url.openBrowser")]
    UrlOpenBrowser,
    #[serde(rename = "command.run")]
    CommandRun,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModIntentSpec {
    #[serde(rename = "type", alias = "kind")]
    pub kind: ModIntentKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub panel_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub submit: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<ModRegion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mod_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, alias = "command", skip_serializing_if = "Option::is_none")]
    pub command_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<std::collections::BTreeMap<String, ModPrimitiveValue>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<std::collections::BTreeMap<String, ModPrimitiveValue>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ModActionSpec {
    Legacy(String),
    Intent(ModIntentSpec),
}

impl ModActionSpec {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::Legacy(raw) => Some(raw.as_str()),
            Self::Intent(_) => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModConfigFieldKind {
    Boolean,
    Enum,
    Number,
    String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModConfigScope {
    Global,
    Workspace,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModConfigOption {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ModConfigOptionEntry {
    String(String),
    Labeled(ModConfigOption),
}

impl ModConfigOptionEntry {
    fn value_str(&self) -> &str {
        match self {
            Self::String(v) => v.as_str(),
            Self::Labeled(opt) => opt.value.as_str(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModConfigField {
    pub key: String,
    pub label: String,
    pub kind: ModConfigFieldKind,
    pub default_value: ModPrimitiveValue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<ModConfigOptionEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_length: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<ModConfigScope>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModWidgetSpec {
    pub id: String,
    pub kind: ModWidgetKind,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_data_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<ModWidgetTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<ModActionSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact_in_status_bar: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items_source: Option<ModDataSliceKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_items: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_action: Option<ModActionSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent: Option<ModActionSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_when: Option<ModShowWhenRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone_rules: Option<Vec<ModToneRule>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slots: Option<Vec<ModRegion>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_key: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModSandboxRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidecar_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_server_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_tool_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KiteModManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub min_kite_version: String,
    pub category: ModCategory,
    pub runtime_kind: ModRuntimeKind,
    #[serde(default)]
    pub tags: Vec<String>,
    pub icon_name: ModIconName,
    pub allowed_regions: Vec<ModRegion>,
    pub default_region: ModRegion,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_slots: Option<Vec<ModRegion>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_slots: Option<Vec<ModRegion>>,
    #[serde(default)]
    pub data_sources: Vec<ModDataSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_slices: Option<Vec<ModDataSliceKey>>,
    #[serde(default)]
    pub widgets: Vec<ModWidgetSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox_ref: Option<ModSandboxRef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub config_schema: Vec<ModConfigField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_scope: Option<ModConfigScope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_images: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSemver {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Vec<String>,
}

pub fn parse_semver(label: &str, raw: &str) -> Result<ParsedSemver, String> {
    if raw.len() > 64 || raw != raw.trim() || raw.chars().any(char::is_whitespace) {
        return Err(format!(
            "Mod field '{label}' must be a valid semver string without whitespace."
        ));
    }
    if contains_unsafe_injection(raw) {
        return Err(format!(
            "Mod field '{label}' contains disallowed tokens."
        ));
    }

    let without_build = match raw.split_once('+') {
        Some((head, build)) => {
            if !is_valid_semver_ident_list(build) {
                return Err(format!(
                    "Mod field '{label}' has invalid semver build metadata."
                ));
            }
            head
        }
        None => raw,
    };

    let (core, pre) = match without_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (without_build, None),
    };

    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return Err(format!(
            "Mod field '{label}' ('{raw}') must follow MAJOR.MINOR.PATCH semver syntax."
        ));
    }
    let mut nums = [0u64; 3];
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!(
                "Mod field '{label}' ('{raw}') contains non-numeric version segment."
            ));
        }
        if part.len() > 1 && part.starts_with('0') {
            return Err(format!(
                "Mod field '{label}' ('{raw}') cannot contain leading-zero numeric segments."
            ));
        }
        nums[idx] = part.parse::<u64>().map_err(|_| {
            format!("Mod field '{label}' ('{raw}') has an out-of-range numeric version segment.")
        })?;
    }

    let prerelease = if let Some(pre_str) = pre {
        if !is_valid_semver_ident_list(pre_str) {
            return Err(format!(
                "Mod field '{label}' ('{raw}') has invalid semver prerelease suffix."
            ));
        }
        pre_str.split('.').map(str::to_string).collect()
    } else {
        Vec::new()
    };

    Ok(ParsedSemver {
        major: nums[0],
        minor: nums[1],
        patch: nums[2],
        prerelease,
    })
}

pub fn validate_semver(label: &str, raw: &str) -> Result<(), String> {
    parse_semver(label, raw).map(|_| ())
}

pub fn compare_semver(a: &ParsedSemver, b: &ParsedSemver) -> Ordering {
    let core_ord = (a.major, a.minor, a.patch).cmp(&(b.major, b.minor, b.patch));
    if core_ord != Ordering::Equal {
        return core_ord;
    }
    match (a.prerelease.is_empty(), b.prerelease.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => {
            for (seg_a, seg_b) in a.prerelease.iter().zip(b.prerelease.iter()) {
                let a_num = seg_a.bytes().all(|c| c.is_ascii_digit()).then(|| seg_a.parse::<u64>().ok()).flatten();
                let b_num = seg_b.bytes().all(|c| c.is_ascii_digit()).then(|| seg_b.parse::<u64>().ok()).flatten();
                let ord = match (a_num, b_num) {
                    (Some(na), Some(nb)) => na.cmp(&nb),
                    (Some(_), None) => Ordering::Less,
                    (None, Some(_)) => Ordering::Greater,
                    (None, None) => seg_a.cmp(seg_b),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            a.prerelease.len().cmp(&b.prerelease.len())
        }
    }
}

pub fn check_min_kite_version(min_kite_version: &str, current_kite_version: &str) -> Result<(), String> {
    let min_ver = parse_semver("minKiteVersion", min_kite_version)?;
    let current_ver = parse_semver("currentKiteVersion", current_kite_version)?;
    if compare_semver(&min_ver, &current_ver) == Ordering::Greater {
        return Err(format!(
            "Mod requires Kite version >= {min_kite_version}, but current Kite version is {current_kite_version}."
        ));
    }
    Ok(())
}

fn is_valid_semver_ident_list(raw: &str) -> bool {
    if raw.is_empty() {
        return false;
    }
    raw.split('.').all(|seg| {
        !seg.is_empty()
            && seg
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

fn is_valid_ident_segment(seg: &str) -> bool {
    if seg.is_empty() || seg.len() > 32 || FORBIDDEN_OBJECT_KEYS.contains(&seg) {
        return false;
    }
    let bytes = seg.as_bytes();
    if !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

fn is_valid_data_path(raw: &str, allow_v2_slices: bool) -> bool {
    if ALLOWED_MOD_DATA_KEYS.contains(&raw) {
        return true;
    }
    if !allow_v2_slices || raw.len() > 96 || contains_unsafe_injection(raw) {
        return false;
    }
    let parts: Vec<&str> = raw.split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return false;
    }
    if !ALLOWED_MOD_DATA_SLICE_NAMESPACES.contains(&parts[0]) {
        return false;
    }
    parts[1..].iter().all(|seg| is_valid_ident_segment(seg))
}

fn strip_safe_item_placeholders(raw: &str) -> Result<String, String> {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            return Err("Unclosed placeholder token in mod intent parameter.".to_string());
        };
        let token = after_open[..end].trim();
        let Some(field) = token.strip_prefix("item.") else {
            return Err(format!(
                "Disallowed template placeholder '{{{{{token}}}}}': only '{{{{item.<field>}}}}' is allowed."
            ));
        };
        if !is_valid_ident_segment(field) {
            return Err(format!(
                "Invalid item placeholder field '{field}' in mod intent parameter."
            ));
        }
        out.push_str("item_placeholder");
        rest = &after_open[end + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

fn validate_safe_template_text(label: &str, raw: &str, max_len: usize) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > max_len {
        return Err(format!(
            "Mod field '{label}' must be between 1 and {max_len} characters."
        ));
    }
    let stripped = strip_safe_item_placeholders(trimmed)?;
    validate_safe_text(label, &stripped, max_len + 64, false)
}

fn validate_safe_browser_url(label: &str, raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || trimmed.chars().any(char::is_whitespace) {
        return Err(format!("Mod field '{label}' must be a valid non-empty URL."));
    }
    if trimmed.starts_with("{{") && trimmed.ends_with("}}") {
        let stripped = strip_safe_item_placeholders(trimmed)?;
        if stripped == "item_placeholder" {
            return Ok(());
        }
    }
    let stripped = strip_safe_item_placeholders(trimmed)?;
    if contains_unsafe_injection(&stripped) {
        return Err(format!(
            "Mod field '{label}' contains disallowed injection tokens."
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    let allowed_prefix = lower.starts_with("https://")
        || lower.starts_with("http://localhost:")
        || lower.starts_with("http://localhost/")
        || lower == "http://localhost"
        || lower.starts_with("http://127.0.0.1:")
        || lower.starts_with("http://127.0.0.1/")
        || lower == "http://127.0.0.1"
        || lower.starts_with("http://[::1]:")
        || lower.starts_with("http://[::1]/")
        || lower == "http://[::1]";
    if !allowed_prefix {
        return Err(format!(
            "Mod field '{label}' must use https:// or local http://localhost|127.0.0.1 URL."
        ));
    }
    Ok(())
}

fn validate_safe_relative_file_param(label: &str, raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 260 {
        return Err(format!("Mod field '{label}' must be a safe file path."));
    }
    let stripped = strip_safe_item_placeholders(trimmed)?;
    if contains_unsafe_injection(&stripped)
        || trimmed.contains(['\0', '\r', '\n', '\\'])
        || trimmed.starts_with('/')
        || trimmed.contains("..")
    {
        return Err(format!(
            "Mod field '{label}' contains disallowed path traversal or unsafe tokens."
        ));
    }
    Ok(())
}

fn validate_safe_id_param(label: &str, raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || trimmed.chars().any(char::is_whitespace) {
        return Err(format!("Mod field '{label}' must be a compact identifier."));
    }
    let stripped = strip_safe_item_placeholders(trimmed)?;
    validate_safe_text(label, &stripped, 192, false)
}

fn validate_intent_param_map(
    label: &str,
    map: &std::collections::BTreeMap<String, ModPrimitiveValue>,
) -> Result<(), String> {
    if map.len() > 12 {
        return Err(format!("{label} exceeds maximum parameter count (12)."));
    }
    for (k, v) in map {
        if !is_valid_ident_segment(k) {
            return Err(format!("{label} contains invalid parameter key '{k}'."));
        }
        match v {
            ModPrimitiveValue::Float(f) if !f.is_finite() => {
                return Err(format!("{label}.{k} must be a finite number."));
            }
            ModPrimitiveValue::String(s) => {
                validate_safe_template_text(&format!("{label}.{k}"), s, 280)?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn validate_intent_object(label: &str, intent: &ModIntentSpec) -> Result<(), String> {
    if let Some(lbl) = intent.label.as_deref() {
        validate_safe_text(&format!("{label}.label"), lbl, 48, false)?;
    }
    if let Some(params) = &intent.params {
        validate_intent_param_map(&format!("{label}.params"), params)?;
        // Template-form intent (`{ type, params?, label? }`) validated via params map.
        return Ok(());
    }
    if let Some(args) = &intent.args {
        validate_intent_param_map(&format!("{label}.args"), args)?;
    }
    match intent.kind {
        ModIntentKind::PanelOpen => {
            let target = intent
                .panel_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (panel.open) requires 'panelId' or 'target'."))?;
            if !ALLOWED_PANEL_TARGETS.contains(&target) {
                return Err(format!("{label} references disallowed panel target '{target}'."));
            }
        }
        ModIntentKind::StageOpen => {
            let target = intent
                .stage_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (stage.open) requires 'stageId' or 'target'."))?;
            if !ALLOWED_STAGE_TARGETS.contains(&target) {
                return Err(format!("{label} references disallowed stage target '{target}'."));
            }
        }
        ModIntentKind::SettingsOpen => {
            let tab = intent
                .tab
                .as_deref()
                .or(intent.target.as_deref())
                .unwrap_or("customizations");
            if !is_valid_strict_slug(tab) {
                return Err(format!("{label} references invalid settings tab '{tab}'."));
            }
        }
        ModIntentKind::PromptInsert => {
            let text = intent
                .text
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (prompt.insert) requires 'text'."))?;
            validate_safe_template_text(&format!("{label}.text"), text, 280)?;
        }
        ModIntentKind::FileOpen => {
            let path = intent
                .path
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (file.open) requires 'path'."))?;
            validate_safe_relative_file_param(&format!("{label}.path"), path)?;
        }
        ModIntentKind::ThreadFocus => {
            let id = intent
                .thread_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (thread.focus) requires 'threadId'."))?;
            validate_safe_id_param(&format!("{label}.threadId"), id)?;
        }
        ModIntentKind::AgentFocus => {
            let id = intent
                .agent_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (agent.focus) requires 'agentId'."))?;
            validate_safe_id_param(&format!("{label}.agentId"), id)?;
        }
        ModIntentKind::ApprovalResolve => {
            if let Some(tid) = intent.thread_id.as_deref() {
                validate_safe_id_param(&format!("{label}.threadId"), tid)?;
            }
            if let Some(aid) = intent.approval_id.as_deref() {
                validate_safe_id_param(&format!("{label}.approvalId"), aid)?;
            }
            if let Some(rid) = intent.request_id.as_deref() {
                validate_safe_id_param(&format!("{label}.requestId"), rid)?;
            }
            if let Some(decision) = intent.decision.as_deref() {
                if decision != "allowOnce" && decision != "approve" && decision != "deny" {
                    return Err(format!(
                        "{label}.decision must be 'approve', 'allowOnce', or 'deny', got '{decision}'."
                    ));
                }
            }
        }
        ModIntentKind::ModOpenDock => {
            let mod_id = intent
                .mod_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (mod.openDock) requires 'modId'."))?;
            if mod_id == DEFAULT_TEMPLATE_ID || !is_valid_strict_slug(mod_id) {
                validate_safe_id_param(&format!("{label}.modId"), mod_id)?;
                if !mod_id.starts_with("{{item.") {
                    return Err(format!("{label}.modId '{mod_id}' must be a valid mod slug."));
                }
            }
        }
        ModIntentKind::UrlOpenBrowser => {
            let url = intent
                .url
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (url.openBrowser) requires 'url'."))?;
            validate_safe_browser_url(&format!("{label}.url"), url)?;
        }
        ModIntentKind::CommandRun => {
            let cmd = intent
                .command_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (command.run) requires 'commandId' or 'command'."))?;
            if !ALLOWED_HOST_COMMANDS.contains(&cmd) {
                return Err(format!(
                    "{label}.commandId '{cmd}' is not in the safe host command allowlist."
                ));
            }
        }
    }
    Ok(())
}

fn validate_action_string(label: &str, raw: &str, allow_v2_intents: bool) -> Result<(), String> {
    if ALLOWED_MOD_ACTIONS.contains(&raw) {
        return Ok(());
    }
    if !allow_v2_intents {
        return Err(format!("{label} references disallowed action '{raw}'."));
    }
    if let Some((prefix, arg)) = raw.split_once(':') {
        match prefix {
            "prompt.insert" => validate_safe_template_text(label, arg, 280),
            "file.open" => validate_safe_relative_file_param(label, arg),
            "thread.focus" | "agent.focus" => validate_safe_id_param(label, arg),
            "approval.resolve" => {
                if arg == "allowOnce" || arg == "deny" || arg.starts_with("{{item.") {
                    validate_safe_id_param(label, arg)
                } else {
                    Err(format!(
                        "{label} approval.resolve argument '{arg}' must be 'allowOnce' or 'deny'."
                    ))
                }
            }
            "mod.openDock" => {
                if arg != DEFAULT_TEMPLATE_ID && is_valid_strict_slug(arg) {
                    Ok(())
                } else {
                    Err(format!("{label} mod.openDock target '{arg}' must be a valid mod slug."))
                }
            }
            "url.openBrowser" => validate_safe_browser_url(label, arg),
            "command.run" => {
                if ALLOWED_HOST_COMMANDS.contains(&arg) {
                    Ok(())
                } else {
                    Err(format!(
                        "{label} command.run target '{arg}' is not in the safe host command allowlist."
                    ))
                }
            }
            _ => Err(format!("{label} references disallowed action '{raw}'.")),
        }
    } else if raw == "approval.resolve" {
        Ok(())
    } else {
        Err(format!("{label} references disallowed action '{raw}'."))
    }
}

fn validate_action_spec(label: &str, action: &ModActionSpec, allow_v2_intents: bool) -> Result<(), String> {
    match action {
        ModActionSpec::Legacy(raw) => validate_action_string(label, raw, allow_v2_intents),
        ModActionSpec::Intent(obj) => validate_intent_object(label, obj),
    }
}

fn validate_show_when(label: &str, rule: &ModShowWhenRule) -> Result<(), String> {
    if !is_valid_data_path(&rule.key, true) {
        return Err(format!("{label}.key '{}' is not in the data allowlist.", rule.key));
    }
    match rule.op {
        ModConditionOp::Gt | ModConditionOp::Gte | ModConditionOp::Lt | ModConditionOp::Lte => {
            let Some(val) = &rule.value else {
                return Err(format!("{label} numeric comparison requires a numeric 'value'."));
            };
            if val.as_f64().is_none() {
                return Err(format!("{label} numeric comparison requires a finite number 'value'."));
            }
        }
        ModConditionOp::Eq | ModConditionOp::Neq => {
            let Some(val) = &rule.value else {
                return Err(format!("{label} equality comparison requires 'value'."));
            };
            match val {
                ModPrimitiveValue::Float(f) if !f.is_finite() => {
                    return Err(format!("{label}.value must be a finite number."));
                }
                ModPrimitiveValue::String(s) => {
                    validate_safe_text(&format!("{label}.value"), s, 120, true)?;
                }
                _ => {}
            }
        }
        ModConditionOp::Truthy | ModConditionOp::Falsy | ModConditionOp::NonEmpty => {
            if rule.value.is_some() {
                return Err(format!("{label} unary operator cannot declare 'value'."));
            }
        }
    }
    Ok(())
}

fn validate_config_schema(fields: &[ModConfigField]) -> Result<(), String> {
    if fields.len() > MAX_MOD_CONFIG_FIELDS {
        return Err(format!(
            "Mod field 'configSchema' exceeds maximum of {MAX_MOD_CONFIG_FIELDS} entries."
        ));
    }
    let mut seen_keys = HashSet::new();
    for (idx, field) in fields.iter().enumerate() {
        let prefix = format!("configSchema[{idx}]");
        let valid_key = !field.key.is_empty()
            && field.key.len() <= 48
            && !FORBIDDEN_OBJECT_KEYS.contains(&field.key.as_str())
            && field.key.as_bytes()[0].is_ascii_alphabetic()
            && field
                .key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if !valid_key {
            return Err(format!(
                "Invalid configSchema key '{}' at {prefix}.key.",
                field.key
            ));
        }
        if !seen_keys.insert(field.key.as_str()) {
            return Err(format!("Duplicate configSchema key '{}'.", field.key));
        }
        validate_safe_text(&format!("{prefix}.label"), &field.label, 64, false)?;
        if let Some(desc) = field.description.as_deref() {
            validate_safe_text(&format!("{prefix}.description"), desc, 180, false)?;
        }

        match field.kind {
            ModConfigFieldKind::Boolean => {
                if !matches!(field.default_value, ModPrimitiveValue::Bool(_)) {
                    return Err(format!("{prefix} (boolean) requires a boolean defaultValue."));
                }
                if field.options.is_some() || field.min.is_some() || field.max.is_some() {
                    return Err(format!("{prefix} (boolean) cannot declare options, min, or max."));
                }
            }
            ModConfigFieldKind::Enum => {
                let ModPrimitiveValue::String(ref default_str) = field.default_value else {
                    return Err(format!("{prefix} (enum) requires a string defaultValue."));
                };
                if field.min.is_some() || field.max.is_some() {
                    return Err(format!("{prefix} (enum) cannot declare min or max."));
                }
                let Some(opts) = field.options.as_deref() else {
                    return Err(format!("{prefix} (enum) must declare non-empty 'options'."));
                };
                if opts.is_empty() || opts.len() > MAX_MOD_CONFIG_OPTIONS {
                    return Err(format!(
                        "{prefix}.options must contain between 1 and {MAX_MOD_CONFIG_OPTIONS} items."
                    ));
                }
                let mut seen_vals = HashSet::new();
                for (o_idx, entry) in opts.iter().enumerate() {
                    let val = entry.value_str();
                    validate_safe_text(&format!("{prefix}.options[{o_idx}]"), val, 64, false)?;
                    if let ModConfigOptionEntry::Labeled(opt) = entry {
                        validate_safe_text(
                            &format!("{prefix}.options[{o_idx}].label"),
                            &opt.label,
                            64,
                            false,
                        )?;
                    }
                    if !seen_vals.insert(val) {
                        return Err(format!("Duplicate enum option '{val}' in {prefix}.options."));
                    }
                }
                if !seen_vals.contains(default_str.as_str()) {
                    return Err(format!(
                        "{prefix}.defaultValue ('{default_str}') must match one of its options."
                    ));
                }
            }
            ModConfigFieldKind::Number => {
                let Some(default_num) = field.default_value.as_f64() else {
                    return Err(format!("{prefix} (number) requires a finite numeric defaultValue."));
                };
                if field.options.is_some() || field.max_length.is_some() {
                    return Err(format!("{prefix} (number) cannot declare options or maxLength."));
                }
                if let Some(step) = field.step {
                    if !step.is_finite() || step <= 0.0 {
                        return Err(format!("{prefix}.step must be a positive finite number."));
                    }
                }
                if let Some(min) = field.min {
                    if !min.is_finite() {
                        return Err(format!("{prefix}.min must be finite."));
                    }
                    if default_num < min {
                        return Err(format!("{prefix}.defaultValue ({default_num}) is below min ({min})."));
                    }
                }
                if let Some(max) = field.max {
                    if !max.is_finite() {
                        return Err(format!("{prefix}.max must be finite."));
                    }
                    if default_num > max {
                        return Err(format!("{prefix}.defaultValue ({default_num}) exceeds max ({max})."));
                    }
                }
                if let (Some(min), Some(max)) = (field.min, field.max) {
                    if min > max {
                        return Err(format!("{prefix}.min ({min}) cannot exceed max ({max})."));
                    }
                }
            }
            ModConfigFieldKind::String => {
                let ModPrimitiveValue::String(ref default_str) = field.default_value else {
                    return Err(format!("{prefix} (string) requires a string defaultValue."));
                };
                validate_safe_text(&format!("{prefix}.defaultValue"), default_str, 256, true)?;
                if let Some(max_len) = field.max_length {
                    if max_len == 0 || max_len > 4096 {
                        return Err(format!("{prefix}.maxLength must be between 1 and 4096."));
                    }
                }
                if field.options.is_some() || field.min.is_some() || field.max.is_some() || field.step.is_some() {
                    return Err(format!("{prefix} (string) cannot declare options, min, max, or step."));
                }
            }
        }
    }
    Ok(())
}

fn validate_sandbox_identifier(label: &str, raw: &str) -> Result<(), String> {
    validate_safe_text(label, raw, 64, false)?;
    if raw != raw.trim()
        || raw.chars().any(char::is_whitespace)
        || raw.contains("..")
        || raw.contains(['/', '\\', ':'])
    {
        return Err(format!(
            "Mod field '{label}' contains invalid path or whitespace characters."
        ));
    }
    Ok(())
}

fn validate_sandbox_view_path(label: &str, raw: &str) -> Result<(), String> {
    validate_safe_text(label, raw, 256, false)?;
    if raw != raw.trim()
        || raw.chars().any(char::is_whitespace)
        || raw.contains(['\\', ':'])
        || raw.starts_with('/')
    {
        return Err(format!(
            "Mod field '{label}' must be a clean relative path without drive/scheme prefixes."
        ));
    }
    for seg in raw.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
            return Err(format!(
                "Mod field '{label}' contains invalid or traversing segment '{seg}'."
            ));
        }
    }
    Ok(())
}

fn validate_widget(idx: usize, widget: &ModWidgetSpec, allow_v2: bool) -> Result<(), String> {
    if !is_valid_strict_slug(&widget.id) {
        return Err(format!(
            "Invalid widget id '{}' at widgets[{idx}]: expected slug matching ^[a-z0-9][a-z0-9-]{{0,62}}$.",
            widget.id
        ));
    }
    validate_safe_text(&format!("widgets[{idx}].label"), &widget.label, 80, false)?;

    if let Some(key) = widget.data_key.as_deref() {
        if !is_valid_data_path(key, allow_v2) {
            return Err(format!(
                "Mod widget '{}' references disallowed dataKey '{key}'.",
                widget.id
            ));
        }
    }
    if let Some(key) = widget.secondary_data_key.as_deref() {
        if !is_valid_data_path(key, allow_v2) {
            return Err(format!(
                "Mod widget '{}' references disallowed secondaryDataKey '{key}'.",
                widget.id
            ));
        }
    }
    if let Some(action) = &widget.action {
        validate_action_spec(&format!("widgets[{idx}].action"), action, allow_v2)?;
    }
    if let Some(action_label) = widget.action_label.as_deref() {
        validate_safe_text(
            &format!("widgets[{idx}].actionLabel"),
            action_label,
            40,
            false,
        )?;
    }
    if let Some(max_items) = widget.max_items {
        if max_items == 0 || max_items > MAX_MOD_ITEM_LIST_ITEMS {
            return Err(format!(
                "Mod widget '{}' maxItems ({max_items}) must be between 1 and {MAX_MOD_ITEM_LIST_ITEMS}.",
                widget.id
            ));
        }
    }
    if let Some(item_action) = &widget.item_action {
        validate_action_spec(&format!("widgets[{idx}].itemAction"), item_action, true)?;
    }
    if let Some(intent) = &widget.intent {
        validate_action_spec(&format!("widgets[{idx}].intent"), intent, true)?;
    }
    if let Some(series_key) = widget.series_key.as_deref() {
        if !is_valid_data_path(series_key, true) {
            return Err(format!(
                "Mod widget '{}' references disallowed seriesKey '{series_key}'.",
                widget.id
            ));
        }
    }
    if let Some(slots) = widget.slots.as_deref() {
        if slots.len() > MAX_MOD_ALLOWED_REGIONS {
            return Err(format!(
                "Mod widget '{}' slots exceeds maximum of {MAX_MOD_ALLOWED_REGIONS} entries.",
                widget.id
            ));
        }
    }
    if let Some(show_when) = &widget.show_when {
        validate_show_when(&format!("widgets[{idx}].showWhen"), show_when)?;
    }
    if let Some(tone_rules) = widget.tone_rules.as_deref() {
        if tone_rules.len() > MAX_MOD_TONE_RULES {
            return Err(format!(
                "Mod widget '{}' toneRules exceeds maximum of {MAX_MOD_TONE_RULES} rules.",
                widget.id
            ));
        }
        for (r_idx, rule) in tone_rules.iter().enumerate() {
            validate_show_when(&format!("widgets[{idx}].toneRules[{r_idx}].when"), &rule.when)?;
        }
    }

    Ok(())
}

pub fn validate_mod_regions_and_sources(
    allowed_regions: &[ModRegion],
    default_region: ModRegion,
    data_sources: &[ModDataSource],
) -> Result<(), String> {
    if allowed_regions.is_empty() || allowed_regions.len() > MAX_MOD_ALLOWED_REGIONS {
        return Err(format!(
            "Mod field 'allowedRegions' must contain between 1 and {MAX_MOD_ALLOWED_REGIONS} entries."
        ));
    }
    let mut seen_regions = HashSet::new();
    for region in allowed_regions {
        if !seen_regions.insert(*region) {
            return Err("Mod field 'allowedRegions' cannot contain duplicate regions.".to_string());
        }
    }
    if !seen_regions.contains(&default_region) {
        return Err(
            "Mod field 'defaultRegion' must be included in 'allowedRegions'.".to_string(),
        );
    }

    if data_sources.len() > MAX_MOD_DATA_SOURCES {
        return Err(format!(
            "Mod field 'dataSources' exceeds maximum of {MAX_MOD_DATA_SOURCES} entries."
        ));
    }
    let mut seen_sources = HashSet::new();
    for source in data_sources {
        if !seen_sources.insert(*source) {
            return Err("Mod field 'dataSources' cannot contain duplicate entries.".to_string());
        }
    }
    Ok(())
}

pub fn validate_mod_manifest(manifest: &KiteModManifest) -> Result<(), String> {
    if !SUPPORTED_MOD_SCHEMA_VERSIONS.contains(&manifest.schema_version) {
        return Err(format!(
            "Unsupported mod schemaVersion {} (expected 1 or 2).",
            manifest.schema_version
        ));
    }
    if !is_valid_strict_slug(&manifest.id) || manifest.id == DEFAULT_TEMPLATE_ID {
        return Err(format!(
            "Invalid or reserved mod id '{}': expected slug matching ^[a-z0-9][a-z0-9-]{{0,62}}$ and never 'default'.",
            manifest.id
        ));
    }

    validate_safe_text("name", &manifest.name, 64, false)?;
    validate_semver("version", &manifest.version)?;
    validate_safe_text("description", &manifest.description, 280, false)?;
    validate_safe_text("author", &manifest.author, 64, false)?;
    check_min_kite_version(&manifest.min_kite_version, CURRENT_KITE_VERSION)?;

    if manifest.tags.len() > MAX_MOD_TAGS {
        return Err(format!(
            "Mod field 'tags' exceeds maximum of {MAX_MOD_TAGS} items."
        ));
    }
    for (idx, tag) in manifest.tags.iter().enumerate() {
        validate_safe_text(&format!("tags[{idx}]"), tag, 32, false)?;
    }

    validate_mod_regions_and_sources(
        &manifest.allowed_regions,
        manifest.default_region,
        &manifest.data_sources,
    )?;

    if let Some(allowed_slots) = manifest.allowed_slots.as_deref() {
        if allowed_slots.is_empty() || allowed_slots.len() > MAX_MOD_ALLOWED_REGIONS {
            return Err(format!(
                "Mod field 'allowedSlots' must contain between 1 and {MAX_MOD_ALLOWED_REGIONS} entries."
            ));
        }
        let mut seen = HashSet::new();
        for slot in allowed_slots {
            if !seen.insert(*slot) {
                return Err("Mod field 'allowedSlots' cannot contain duplicate slots.".to_string());
            }
        }
        if let Some(default_slots) = manifest.default_slots.as_deref() {
            for slot in default_slots {
                if !seen.contains(slot) {
                    return Err("Every entry in 'defaultSlots' must be listed in 'allowedSlots'.".to_string());
                }
            }
        }
    }
    if let Some(data_slices) = manifest.data_slices.as_deref() {
        if data_slices.len() > MAX_MOD_DATA_SOURCES {
            return Err(format!(
                "Mod field 'dataSlices' exceeds maximum of {MAX_MOD_DATA_SOURCES} entries."
            ));
        }
        let mut seen = HashSet::new();
        for slice in data_slices {
            if !seen.insert(*slice) {
                return Err("Mod field 'dataSlices' cannot contain duplicate slices.".to_string());
            }
        }
    }

    let min_widgets = match manifest.runtime_kind {
        ModRuntimeKind::Declarative => 1,
        ModRuntimeKind::SandboxedSidecar | ModRuntimeKind::SandboxedMcp => 0,
    };
    if manifest.widgets.len() < min_widgets || manifest.widgets.len() > MAX_MOD_WIDGETS {
        return Err(format!(
            "Mod field 'widgets' must contain between {min_widgets} and {MAX_MOD_WIDGETS} items for this runtimeKind."
        ));
    }

    let allow_v2 = manifest.schema_version >= MOD_SCHEMA_VERSION_V2;
    let mut seen_widget_ids = HashSet::new();
    for (idx, widget) in manifest.widgets.iter().enumerate() {
        validate_widget(idx, widget, allow_v2)?;
        if !seen_widget_ids.insert(widget.id.as_str()) {
            return Err(format!(
                "Duplicate widget id '{}' inside mod '{}'.",
                widget.id, manifest.id
            ));
        }
    }

    if !manifest.config_schema.is_empty() {
        validate_config_schema(&manifest.config_schema)?;
    }

    if let Some(sandbox) = &manifest.sandbox_ref {
        if let Some(sidecar_id) = sandbox.sidecar_id.as_deref() {
            validate_sandbox_identifier("sandboxRef.sidecarId", sidecar_id)?;
        }
        if let Some(view_path) = sandbox.view_path.as_deref() {
            validate_sandbox_view_path("sandboxRef.viewPath", view_path)?;
        }
        if let Some(server) = sandbox.mcp_server_name.as_deref() {
            validate_sandbox_identifier("sandboxRef.mcpServerName", server)?;
        }
        if let Some(tool) = sandbox.mcp_tool_name.as_deref() {
            validate_sandbox_identifier("sandboxRef.mcpToolName", tool)?;
        }
    }

    match manifest.runtime_kind {
        ModRuntimeKind::Declarative => {}
        ModRuntimeKind::SandboxedSidecar => {
            let Some(sandbox) = &manifest.sandbox_ref else {
                return Err("Mod with runtimeKind 'sandboxed-sidecar' requires 'sandboxRef'.".to_string());
            };
            if sandbox
                .sidecar_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                return Err(
                    "Mod with runtimeKind 'sandboxed-sidecar' requires 'sandboxRef.sidecarId'."
                        .to_string(),
                );
            }
        }
        ModRuntimeKind::SandboxedMcp => {
            let Some(sandbox) = &manifest.sandbox_ref else {
                return Err("Mod with runtimeKind 'sandboxed-mcp' requires 'sandboxRef'.".to_string());
            };
            if sandbox
                .mcp_server_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                return Err(
                    "Mod with runtimeKind 'sandboxed-mcp' requires 'sandboxRef.mcpServerName'."
                        .to_string(),
                );
            }
        }
    }

    if let Some(url) = manifest.preview_image_url.as_deref() {
        validate_preview_image_ref("previewImageUrl", url, true)?;
    }
    if let Some(images) = manifest.preview_images.as_ref() {
        validate_preview_images_map("previewImages", images)?;
    }
    if let Some(sha) = manifest.preview_image_sha256.as_deref() {
        validate_preview_image_sha256("previewImageSha256", sha)?;
    }

    Ok(())
}

pub fn parse_and_validate_mod_manifest(bytes: &[u8]) -> Result<KiteModManifest, String> {
    if bytes.is_empty() {
        return Err("Mod manifest is empty.".to_string());
    }
    if bytes.len() > MAX_MOD_MANIFEST_BYTES {
        return Err(format!(
            "Mod manifest exceeds maximum allowed size ({MAX_MOD_MANIFEST_BYTES} bytes)."
        ));
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|err| format!("Mod manifest is not valid UTF-8: {err}"))?;
    let manifest: KiteModManifest = serde_json::from_str(text)
        .map_err(|err| format!("Invalid mod.json manifest: {err}"))?;
    validate_mod_manifest(&manifest)?;
    Ok(manifest)
}
