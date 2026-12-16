//! Strict data-only `KiteTemplateManifest` (schemaVersion: 1 | 2 | 3) parser and security validator.

pub use crate::surface_tree::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const TEMPLATE_SCHEMA_VERSION: u32 = 1;
pub const TEMPLATE_SCHEMA_VERSION_V2: u32 = 2;
pub const TEMPLATE_SCHEMA_VERSION_V3: u32 = 3;
pub const SUPPORTED_TEMPLATE_SCHEMA_VERSIONS: &[u32] = &[
    TEMPLATE_SCHEMA_VERSION,
    TEMPLATE_SCHEMA_VERSION_V2,
    TEMPLATE_SCHEMA_VERSION_V3,
];
pub const MAX_MANIFEST_BYTES: usize = 128 * 1024;
pub const DEFAULT_TEMPLATE_ID: &str = "default";
pub const MAX_PREVIEW_TAGS: usize = 16;
pub const MAX_SWATCHES: usize = 8;
pub const MAX_DEFAULT_DOCK_PANELS: usize = 16;
pub const MAX_RECOMMENDED_MODS: usize = 8;
pub const MAX_LAYOUT_REGIONS: usize = 6;
pub const MAX_TEMPLATE_OPTIONS: usize = 3;
pub const MAX_OPTION_CHOICES: usize = 6;

pub const ALLOWED_ASSET_EXTENSIONS: &[&str] = &["webp", "png", "jpg", "jpeg"];

pub const ALLOWED_PREVIEW_VARIANTS: &[&str] = &[
    "default",
    "thread",
    "code",
    "right-dock",
    "sidebar",
    "status-bar",
    "composer",
    "titlebar",
    "context",
];

pub fn is_allowed_preview_variant(raw: &str) -> bool {
    ALLOWED_PREVIEW_VARIANTS.contains(&raw)
}

pub const KNOWN_DOCK_PANEL_IDS: &[&str] = &[
    "agents",
    "browser",
    "files",
    "diffs",
    "terminal",
    "tasks",
    "prompts",
    "voice-transcript",
    "quotas",
    "skills",
    "odd-tracker",
    "project-roadmap",
    "show",
    "sidecar",
    "mcp-app",
];

pub const LEGACY_DOCK_PANEL_ALIASES: &[(&str, &str)] = &[
    ("dashboard", "agents"),
    ("subagents", "agents"),
];

pub fn normalize_dock_panel_id(panel_id: &str) -> &str {
    for &(legacy, canonical) in LEGACY_DOCK_PANEL_ALIASES {
        if panel_id == legacy {
            return canonical;
        }
    }
    panel_id
}

pub fn is_known_dock_panel_id(panel_id: &str) -> bool {
    let canonical = normalize_dock_panel_id(panel_id);
    KNOWN_DOCK_PANEL_IDS.contains(&canonical)
}

fn normalize_dock_panel_list(panels: &mut Vec<String>) {
    let mut normalized = Vec::with_capacity(panels.len());
    for panel_id in panels.iter() {
        let canonical = normalize_dock_panel_id(panel_id).to_string();
        if !normalized.contains(&canonical) {
            normalized.push(canonical);
        }
    }
    *panels = normalized;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SidebarPosition {
    #[default]
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DockPosition {
    #[default]
    Right,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SidebarVariant {
    #[default]
    Full,
    CompactRail,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SidebarMode {
    #[default]
    WorkspaceTree,
    TriageInbox,
    FilesFirst,
    IconRail,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StagePreset {
    #[default]
    Default,
    CommandCenter,
    PlansBoard,
    AgentBoard,
    ReviewStudio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StageArrangement {
    #[default]
    Single,
    SplitPair,
    CommandCenter,
    PlansBoard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReadingMeasure {
    #[default]
    Fluid,
    Focused,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BottomDrawerVisibility {
    Open,
    PeekStrip,
    #[default]
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LayoutTopBand {
    #[default]
    None,
    AgentBoard,
    MissionHeader,
    ZenBar,
    PlansStrip,
    ThreadsHeader,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LayoutBottomBand {
    #[default]
    None,
    MissionArray,
    ZenDots,
    IdeStatusStrip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LayoutWorkspaceCompanion {
    #[default]
    None,
    CodeEditorTop,
    CodeEditorLeft,
    ReviewDiffLeft,
    SpecPreviewRight,
    AgentBoardLeft,
    MissionArrayRight,
    ZenRailLeft,
    PlansSplit,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateShellCompositionSpec {
    #[serde(default)]
    pub top_band: Option<LayoutTopBand>,
    #[serde(default)]
    pub top_band_height_px: Option<f32>,
    #[serde(default)]
    pub bottom_band: Option<LayoutBottomBand>,
    #[serde(default)]
    pub bottom_band_height_px: Option<f32>,
    #[serde(default)]
    pub workspace_companion: Option<LayoutWorkspaceCompanion>,
    #[serde(default)]
    pub companion_ratio_pct: Option<f32>,
    #[serde(default)]
    pub frame_workspace: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TemplateOptionKind {
    Switch,
    Choice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TemplateOptionValue {
    Bool(bool),
    String(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RegionVisibility {
    #[default]
    Visible,
    Collapsed,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StatusBarVisibility {
    #[default]
    Hidden,
    Visible,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LayoutDirection {
    Row,
    Col,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LayoutRegionRole {
    Sidebar,
    MainStage,
    RightDock,
    BottomDrawer,
    StatusBar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RadiusPreset {
    #[default]
    Default,
    Sharp,
    Soft,
    PillAccent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BorderProfile {
    #[default]
    Hairline,
    Crisp,
    Elevated,
    SoftGlass,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TemplateDensity {
    Compact,
    #[default]
    Balanced,
    Spacious,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SurfaceChromeStyle {
    #[default]
    Islands,
    FlushIde,
    EditorialMinimal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TabStripStyle {
    #[default]
    Pills,
    Underline,
    Segmented,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IconProfile {
    #[default]
    LucideDefault,
    ThinEditorial,
    BoldGeometric,
    Rounded,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateWireframeDescriptor {
    #[serde(default)]
    pub sidebar_position: Option<SidebarPosition>,
    #[serde(default)]
    pub dock_position: Option<DockPosition>,
    #[serde(default)]
    pub surface_style: Option<SurfaceChromeStyle>,
    #[serde(default)]
    pub accent: Option<String>,
    #[serde(default)]
    pub surface: Option<String>,
    #[serde(default)]
    pub ink: Option<String>,
    #[serde(default)]
    pub muted: Option<String>,
    #[serde(default)]
    pub palette: Vec<String>,
    #[serde(default)]
    pub badge: Option<String>,
    #[serde(default)]
    pub stage_preset: Option<StagePreset>,
    #[serde(default)]
    pub status_bar: Option<StatusBarVisibility>,
    #[serde(default)]
    pub sidebar_variant: Option<SidebarVariant>,
    #[serde(default)]
    pub sidebar_mode: Option<SidebarMode>,
    #[serde(default)]
    pub stage_arrangement: Option<StageArrangement>,
    #[serde(default)]
    pub reading_measure: Option<ReadingMeasure>,
    #[serde(default)]
    pub side_dock_split: Option<bool>,
    #[serde(default)]
    pub bottom_drawer_visibility: Option<BottomDrawerVisibility>,
    #[serde(default)]
    pub dock_ratio_pct: Option<f32>,
    #[serde(default)]
    pub recommended_mods: Option<Vec<String>>,
    #[serde(default)]
    pub top_band: Option<LayoutTopBand>,
    #[serde(default)]
    pub bottom_band: Option<LayoutBottomBand>,
    #[serde(default)]
    pub workspace_companion: Option<LayoutWorkspaceCompanion>,
    #[serde(default)]
    pub frame_workspace: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplatePreviewSpec {
    pub wireframe: TemplateWireframeDescriptor,
    #[serde(default)]
    pub swatches: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_images: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_asset: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateRadiusOverrides {
    #[serde(default)]
    pub xs: Option<f32>,
    #[serde(default)]
    pub sm: Option<f32>,
    #[serde(default)]
    pub control: Option<f32>,
    #[serde(default)]
    pub card: Option<f32>,
    #[serde(default)]
    pub dialog: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateShapesSpec {
    pub radius_preset: RadiusPreset,
    pub border_profile: BorderProfile,
    #[serde(default)]
    pub radius_overrides: Option<TemplateRadiusOverrides>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateSpacingOverrides {
    #[serde(default)]
    pub panel_gap_px: Option<f32>,
    #[serde(default)]
    pub control_height_sm_px: Option<f32>,
    #[serde(default)]
    pub control_height_md_px: Option<f32>,
    #[serde(default)]
    pub control_height_lg_px: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateSurfaceStyleSpec {
    pub chrome: SurfaceChromeStyle,
    pub tab_strip: TabStripStyle,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateLayoutProportions {
    #[serde(default)]
    pub sidebar_width_px: Option<f32>,
    #[serde(default)]
    pub dock_ratio_pct: Option<f32>,
    #[serde(default)]
    pub bottom_dock_height_px: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateRegionNode {
    pub role: LayoutRegionRole,
    #[serde(default)]
    pub weight: Option<f32>,
    #[serde(default)]
    pub panel_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateRegionsSpec {
    pub direction: LayoutDirection,
    pub regions: Vec<TemplateRegionNode>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateBottomDrawerSpec {
    pub visibility: BottomDrawerVisibility,
    #[serde(default)]
    pub height_px: Option<f32>,
    #[serde(default)]
    pub default_panels: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateLayoutPatch {
    #[serde(default)]
    pub sidebar_mode: Option<SidebarMode>,
    #[serde(default)]
    pub sidebar_visibility: Option<RegionVisibility>,
    #[serde(default)]
    pub stage_arrangement: Option<StageArrangement>,
    #[serde(default)]
    pub reading_measure: Option<ReadingMeasure>,
    #[serde(default)]
    pub side_dock_split: Option<bool>,
    #[serde(default)]
    pub bottom_drawer: Option<TemplateBottomDrawerSpec>,
    #[serde(default)]
    pub dock_visibility: Option<RegionVisibility>,
    #[serde(default)]
    pub status_bar: Option<StatusBarVisibility>,
    #[serde(default)]
    pub shell_composition: Option<TemplateShellCompositionSpec>,
    #[serde(default)]
    pub surface_tree: Option<LayoutSurfaceTreeNode>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateOptionChoice {
    pub value: String,
    pub label: String,
    pub patch: TemplateLayoutPatch,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KiteTemplateOption {
    pub id: String,
    pub label: String,
    pub kind: TemplateOptionKind,
    pub default_value: TemplateOptionValue,
    #[serde(default)]
    pub choices: Option<Vec<TemplateOptionChoice>>,
    #[serde(default)]
    pub true_patch: Option<TemplateLayoutPatch>,
    #[serde(default)]
    pub false_patch: Option<TemplateLayoutPatch>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateLayoutSpec {
    pub sidebar_position: SidebarPosition,
    pub dock_position: DockPosition,
    #[serde(default)]
    pub sidebar_variant: Option<SidebarVariant>,
    #[serde(default)]
    pub sidebar_mode: Option<SidebarMode>,
    #[serde(default)]
    pub default_dock_panels: Vec<String>,
    #[serde(default)]
    pub stage_preset: Option<StagePreset>,
    #[serde(default)]
    pub stage_arrangement: Option<StageArrangement>,
    #[serde(default)]
    pub reading_measure: Option<ReadingMeasure>,
    #[serde(default)]
    pub sidebar_visibility: Option<RegionVisibility>,
    #[serde(default)]
    pub dock_visibility: Option<RegionVisibility>,
    #[serde(default)]
    pub side_dock_split: Option<bool>,
    #[serde(default)]
    pub bottom_drawer: Option<TemplateBottomDrawerSpec>,
    #[serde(default)]
    pub status_bar: Option<StatusBarVisibility>,
    #[serde(default)]
    pub proportions: Option<TemplateLayoutProportions>,
    #[serde(default)]
    pub recommended_mods: Option<Vec<String>>,
    #[serde(default)]
    pub regions: Option<TemplateRegionsSpec>,
    #[serde(default)]
    pub shell_composition: Option<TemplateShellCompositionSpec>,
    #[serde(default)]
    pub surface_tree: Option<LayoutSurfaceTreeNode>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateSlotsSpec {
    #[serde(default)]
    pub subagent_visualizer: Option<String>,
    #[serde(default)]
    pub chat_composer: Option<String>,
    #[serde(default)]
    pub quotas_visualizer: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateThemeDefaults {
    #[serde(default)]
    pub appearance_mode: Option<String>,
    #[serde(default)]
    pub dark_theme_id: Option<String>,
    #[serde(default)]
    pub light_theme_id: Option<String>,
    #[serde(default)]
    pub accent: Option<String>,
    #[serde(default)]
    pub surface: Option<String>,
    #[serde(default)]
    pub ink: Option<String>,
    #[serde(default)]
    pub diff_added: Option<String>,
    #[serde(default)]
    pub diff_removed: Option<String>,
    #[serde(default)]
    pub daltonized_diffs: Option<bool>,
    #[serde(default, alias = "translucent")]
    pub surface_translucent: Option<bool>,
    #[serde(default, alias = "opacity")]
    pub surface_opacity: Option<f32>,
    #[serde(default, alias = "blur")]
    pub surface_blur: Option<f32>,
    #[serde(default, alias = "contrast")]
    pub surface_contrast: Option<f32>,
    #[serde(default)]
    pub backdrop_preset: Option<String>,
    #[serde(default)]
    pub ui_font: Option<String>,
    #[serde(default)]
    pub code_font: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TemplateAssetsSpec {
    #[serde(default)]
    pub preview_image: Option<String>,
    #[serde(default)]
    pub backdrop_image: Option<String>,
    #[serde(default)]
    pub thumbnail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KiteTemplateManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub min_kite_version: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub preview: TemplatePreviewSpec,
    pub shapes: TemplateShapesSpec,
    pub density: TemplateDensity,
    #[serde(default)]
    pub spacing: Option<TemplateSpacingOverrides>,
    pub surface_style: TemplateSurfaceStyleSpec,
    pub icon_profile: IconProfile,
    pub layout: TemplateLayoutSpec,
    #[serde(default)]
    pub options: Option<Vec<KiteTemplateOption>>,
    #[serde(default)]
    pub slots: Option<TemplateSlotsSpec>,
    #[serde(default)]
    pub theme_defaults: Option<TemplateThemeDefaults>,
    #[serde(default)]
    pub assets: Option<TemplateAssetsSpec>,
}

pub fn is_valid_strict_slug(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.is_empty() || bytes.len() > 63 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

pub fn is_valid_template_slug(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

pub fn contains_unsafe_injection(raw: &str) -> bool {
    if raw.contains(['\0', '\r', '\n', ';', '{', '}']) {
        return true;
    }
    let lower = raw.to_ascii_lowercase();
    [
        "url(",
        "@import",
        "expression(",
        "javascript:",
        "vbscript:",
        "data:text/html",
        "<script",
        "</",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub fn validate_safe_text(
    label: &str,
    raw: &str,
    max_len: usize,
    allow_empty: bool,
) -> Result<(), String> {
    let trimmed = raw.trim();
    if !allow_empty && trimmed.is_empty() {
        return Err(format!("Template field '{label}' cannot be empty."));
    }
    if trimmed.len() > max_len {
        return Err(format!(
            "Template field '{label}' exceeds maximum length ({max_len} bytes)."
        ));
    }
    if contains_unsafe_injection(raw) {
        return Err(format!(
            "Template field '{label}' contains disallowed CSS/script injection tokens."
        ));
    }
    Ok(())
}

pub fn validate_safe_color(label: &str, raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err(format!("Template color '{label}' is invalid."));
    }
    if contains_unsafe_injection(trimmed) {
        return Err(format!(
            "Template color '{label}' contains disallowed injection tokens."
        ));
    }
    let valid_chars = trimmed.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'#' | b'(' | b')' | b',' | b'.' | b'%' | b' ' | b'/' | b'-')
    });
    if !valid_chars {
        return Err(format!("Template color '{label}' contains invalid characters."));
    }
    let lower = trimmed.to_ascii_lowercase();
    let ok = if let Some(hex) = lower.strip_prefix('#') {
        matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit())
    } else if lower.starts_with("rgb(")
        || lower.starts_with("rgba(")
        || lower.starts_with("hsl(")
        || lower.starts_with("hsla(")
        || lower.starts_with("oklch(")
    {
        lower.ends_with(')')
    } else {
        lower.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-')
    };
    if !ok {
        return Err(format!("Template color '{label}' has unsupported syntax."));
    }
    Ok(())
}

pub fn validate_https_url(label: &str, raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return Err(format!("Template URL '{label}' is invalid or too long."));
    }
    if trimmed.chars().any(char::is_whitespace) || contains_unsafe_injection(trimmed) {
        return Err(format!(
            "Template URL '{label}' contains invalid characters or unsafe tokens."
        ));
    }
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return Err(format!("Template URL '{label}' must use https://."));
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || host.contains("..") {
        return Err(format!("Template URL '{label}' has an invalid host."));
    }
    Ok(())
}

pub fn is_allowed_asset_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if let Some((_, ext)) = lower.rsplit_once('.') {
        ALLOWED_ASSET_EXTENSIONS.contains(&ext)
    } else {
        false
    }
}

pub fn validate_relative_raster_asset_path(label: &str, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.chars().any(char::is_whitespace) {
        return Err(format!("Template asset path '{label}' is invalid."));
    }
    if trimmed.contains(['\0', '\r', '\n', '\\', ':']) || contains_unsafe_injection(trimmed) {
        return Err(format!(
            "Template asset path '{label}' contains disallowed characters or drive/URI prefixes."
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return Err(format!(
            "Template asset path '{label}' contains encoded path traversal sequences."
        ));
    }
    if trimmed.starts_with('/') {
        return Err(format!(
            "Template asset path '{label}' must be relative (leading '/' is forbidden)."
        ));
    }

    let mut clean_segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
            return Err(format!(
                "Template asset path '{label}' contains invalid or traversing segment '{seg}'."
            ));
        }
        clean_segments.push(seg);
    }

    let Some(file_name) = clean_segments.last() else {
        return Err(format!("Template asset path '{label}' is empty."));
    };
    if !is_allowed_asset_filename(file_name) {
        return Err(format!(
            "Template asset path '{label}' must reference a static raster image (.webp, .png, .jpg, .jpeg)."
        ));
    }

    Ok(clean_segments.join("/"))
}

pub fn validate_preview_image_sha256(label: &str, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!(
            "Preview SHA-256 '{label}' must be a 64-character hexadecimal digest."
        ));
    }
    Ok(trimmed)
}

pub fn validate_preview_image_ref(
    label: &str,
    raw: &str,
    require_trusted_https: bool,
) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return Err(format!(
            "Preview image reference '{label}' is invalid or too long."
        ));
    }
    if trimmed.chars().any(char::is_whitespace) || contains_unsafe_injection(trimmed) {
        return Err(format!(
            "Preview image reference '{label}' contains whitespace or disallowed injection tokens."
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return Err(format!(
            "Preview image reference '{label}' contains encoded path traversal sequences."
        ));
    }
    if lower.starts_with("https://") {
        validate_https_url(label, trimmed)?;
        if require_trusted_https
            && !crate::catalog::is_trusted_https_url(trimmed)
        {
            return Err(format!(
                "Untrusted preview image origin '{trimmed}' in '{label}'."
            ));
        }
        return Ok(trimmed.to_string());
    }
    if lower.contains("://")
        || lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("vbscript:")
        || trimmed.contains(':')
    {
        return Err(format!(
            "Preview image reference '{label}' must be a trusted https:// URL or a safe relative raster image path."
        ));
    }
    validate_relative_raster_asset_path(label, trimmed)
}

pub fn validate_preview_images_map(
    label: &str,
    map: &BTreeMap<String, String>,
) -> Result<(), String> {
    if map.len() > ALLOWED_PREVIEW_VARIANTS.len() {
        return Err(format!(
            "Preview map '{label}' exceeds maximum of {} variants.",
            ALLOWED_PREVIEW_VARIANTS.len()
        ));
    }
    for (variant, raw_ref) in map {
        if !is_allowed_preview_variant(variant) {
            return Err(format!(
                "Invalid preview variant '{variant}' in '{label}' (allowed: {}).",
                ALLOWED_PREVIEW_VARIANTS.join(", ")
            ));
        }
        validate_preview_image_ref(&format!("{label}.{variant}"), raw_ref, true)?;
    }
    Ok(())
}

fn validate_recommended_mods_list(label: &str, mods: &[String]) -> Result<(), String> {
    if mods.len() > MAX_RECOMMENDED_MODS {
        return Err(format!(
            "Template field '{label}' exceeds maximum of {MAX_RECOMMENDED_MODS} items."
        ));
    }
    for mod_id in mods {
        if !is_valid_strict_slug(mod_id) {
            return Err(format!(
                "Invalid mod id '{mod_id}' in '{label}': expected slug matching ^[a-z0-9][a-z0-9-]{{0,62}}$."
            ));
        }
    }
    Ok(())
}

pub fn validate_wireframe(wireframe: &TemplateWireframeDescriptor) -> Result<(), String> {
    if let Some(accent) = wireframe.accent.as_deref() {
        validate_safe_color("wireframe.accent", accent)?;
    }
    if let Some(surface) = wireframe.surface.as_deref() {
        validate_safe_color("wireframe.surface", surface)?;
    }
    if let Some(ink) = wireframe.ink.as_deref() {
        validate_safe_color("wireframe.ink", ink)?;
    }
    if let Some(muted) = wireframe.muted.as_deref() {
        validate_safe_color("wireframe.muted", muted)?;
    }
    if wireframe.palette.len() > MAX_SWATCHES {
        return Err(format!(
            "Template wireframe.palette cannot exceed {MAX_SWATCHES} entries."
        ));
    }
    for (idx, color) in wireframe.palette.iter().enumerate() {
        validate_safe_color(&format!("wireframe.palette[{idx}]"), color)?;
    }
    if let Some(badge) = wireframe.badge.as_deref() {
        validate_safe_text("wireframe.badge", badge, 32, false)?;
    }
    validate_bounded_f32("wireframe.dockRatioPct", wireframe.dock_ratio_pct, 22.0, 52.0)?;
    if let Some(mods) = wireframe.recommended_mods.as_deref() {
        validate_recommended_mods_list("wireframe.recommendedMods", mods)?;
    }
    Ok(())
}

fn validate_bottom_drawer(label: &str, drawer: &TemplateBottomDrawerSpec) -> Result<(), String> {
    validate_bounded_f32(&format!("{label}.heightPx"), drawer.height_px, 160.0, 480.0)?;
    if let Some(panels) = drawer.default_panels.as_deref() {
        if panels.len() > MAX_DEFAULT_DOCK_PANELS {
            return Err(format!(
                "Template field '{label}.defaultPanels' exceeds maximum of {MAX_DEFAULT_DOCK_PANELS} items."
            ));
        }
        for panel_id in panels {
            if !is_valid_template_slug(panel_id) || !is_known_dock_panel_id(panel_id) {
                return Err(format!(
                    "Invalid panel id '{panel_id}' in '{label}.defaultPanels'."
                ));
            }
        }
    }
    Ok(())
}

pub fn validate_shell_composition(
    label: &str,
    comp: &TemplateShellCompositionSpec,
) -> Result<(), String> {
    validate_bounded_f32(
        &format!("{label}.topBandHeightPx"),
        comp.top_band_height_px,
        36.0,
        420.0,
    )?;
    validate_bounded_f32(
        &format!("{label}.bottomBandHeightPx"),
        comp.bottom_band_height_px,
        26.0,
        320.0,
    )?;
    validate_bounded_f32(
        &format!("{label}.companionRatioPct"),
        comp.companion_ratio_pct,
        22.0,
        68.0,
    )?;
    Ok(())
}

fn validate_layout_patch(label: &str, patch: &TemplateLayoutPatch) -> Result<(), String> {
    if let Some(drawer) = &patch.bottom_drawer {
        validate_bottom_drawer(&format!("{label}.bottomDrawer"), drawer)?;
    }
    if let Some(comp) = &patch.shell_composition {
        validate_shell_composition(&format!("{label}.shellComposition"), comp)?;
    }
    if let Some(tree) = &patch.surface_tree {
        validate_surface_tree(&format!("{label}.surfaceTree"), tree)?;
    }
    Ok(())
}

fn validate_options(options: &[KiteTemplateOption]) -> Result<(), String> {
    if options.len() > MAX_TEMPLATE_OPTIONS {
        return Err(format!(
            "Template field 'options' exceeds maximum of {MAX_TEMPLATE_OPTIONS} items."
        ));
    }
    let mut seen_ids = HashSet::new();
    for (idx, opt) in options.iter().enumerate() {
        let prefix = format!("options[{idx}]");
        if !is_valid_strict_slug(&opt.id) {
            return Err(format!(
                "Invalid option id '{}' in '{prefix}.id': expected slug matching ^[a-z0-9][a-z0-9-]{{0,62}}$.",
                opt.id
            ));
        }
        if !seen_ids.insert(opt.id.clone()) {
            return Err(format!("Duplicate option id '{}' in 'options'.", opt.id));
        }
        validate_safe_text(&format!("{prefix}.label"), &opt.label, 64, false)?;
        match opt.kind {
            TemplateOptionKind::Switch => {
                if !matches!(opt.default_value, TemplateOptionValue::Bool(_)) {
                    return Err(format!(
                        "Option '{prefix}' with kind 'switch' requires a boolean defaultValue."
                    ));
                }
                if opt.choices.is_some() {
                    return Err(format!(
                        "Option '{prefix}' with kind 'switch' cannot declare 'choices'."
                    ));
                }
                if let Some(patch) = &opt.true_patch {
                    validate_layout_patch(&format!("{prefix}.truePatch"), patch)?;
                }
                if let Some(patch) = &opt.false_patch {
                    validate_layout_patch(&format!("{prefix}.falsePatch"), patch)?;
                }
            }
            TemplateOptionKind::Choice => {
                let TemplateOptionValue::String(ref default_choice) = opt.default_value else {
                    return Err(format!(
                        "Option '{prefix}' with kind 'choice' requires a string defaultValue."
                    ));
                };
                if opt.true_patch.is_some() || opt.false_patch.is_some() {
                    return Err(format!(
                        "Option '{prefix}' with kind 'choice' cannot declare truePatch or falsePatch."
                    ));
                }
                let Some(choices) = opt.choices.as_deref() else {
                    return Err(format!(
                        "Option '{prefix}' with kind 'choice' must declare 'choices'."
                    ));
                };
                if choices.len() < 2 || choices.len() > MAX_OPTION_CHOICES {
                    return Err(format!(
                        "Option '{prefix}.choices' must contain between 2 and {MAX_OPTION_CHOICES} items."
                    ));
                }
                let mut seen_values = HashSet::new();
                for (c_idx, choice) in choices.iter().enumerate() {
                    let c_prefix = format!("{prefix}.choices[{c_idx}]");
                    if !is_valid_strict_slug(&choice.value) {
                        return Err(format!(
                            "Invalid choice value '{}' in '{c_prefix}.value'.",
                            choice.value
                        ));
                    }
                    if !seen_values.insert(choice.value.clone()) {
                        return Err(format!(
                            "Duplicate choice value '{}' in '{prefix}.choices'.",
                            choice.value
                        ));
                    }
                    validate_safe_text(&format!("{c_prefix}.label"), &choice.label, 48, false)?;
                    validate_layout_patch(&format!("{c_prefix}.patch"), &choice.patch)?;
                }
                if !seen_values.contains(default_choice) {
                    return Err(format!(
                        "Option '{prefix}.defaultValue' ('{default_choice}') must match one of its choices."
                    ));
                }
            }
        }
    }
    Ok(())
}

fn normalize_layout_patch_panels(patch: &mut TemplateLayoutPatch) {
    if let Some(drawer) = &mut patch.bottom_drawer {
        if let Some(panels) = &mut drawer.default_panels {
            normalize_dock_panel_list(panels);
        }
    }
}

pub fn validate_manifest(
    manifest: &KiteTemplateManifest,
    allow_reserved_default: bool,
) -> Result<(), String> {
    if !SUPPORTED_TEMPLATE_SCHEMA_VERSIONS.contains(&manifest.schema_version) {
        return Err(format!(
            "Unsupported template schemaVersion {} (expected 1, 2, or 3).",
            manifest.schema_version
        ));
    }
    if !is_valid_template_slug(&manifest.id) {
        return Err(format!(
            "Invalid template id '{}': expected lowercase slug matching ^[a-z0-9][a-z0-9-]{{0,63}}$.",
            manifest.id
        ));
    }
    if !allow_reserved_default && manifest.id == DEFAULT_TEMPLATE_ID {
        return Err("Reserved template id 'default' cannot be overwritten by a pack.".to_string());
    }

    validate_safe_text("name", &manifest.name, 120, false)?;
    validate_safe_text("version", &manifest.version, 64, false)?;
    if manifest.version.chars().any(char::is_whitespace) {
        return Err("Template field 'version' cannot contain whitespace.".to_string());
    }
    validate_safe_text("description", &manifest.description, 500, true)?;

    if let Some(author) = manifest.author.as_deref() {
        validate_safe_text("author", author, 120, false)?;
    }
    if let Some(min_ver) = manifest.min_kite_version.as_deref() {
        validate_safe_text("minKiteVersion", min_ver, 64, false)?;
        if min_ver.chars().any(char::is_whitespace) {
            return Err("Template field 'minKiteVersion' cannot contain whitespace.".to_string());
        }
    }

    if manifest.tags.len() > MAX_PREVIEW_TAGS {
        return Err(format!(
            "Template field 'tags' exceeds maximum of {MAX_PREVIEW_TAGS} items."
        ));
    }
    for (idx, tag) in manifest.tags.iter().enumerate() {
        validate_safe_text(&format!("tags[{idx}]"), tag, 32, false)?;
    }

    validate_wireframe(&manifest.preview.wireframe)?;
    if manifest.preview.swatches.len() > MAX_SWATCHES {
        return Err(format!(
            "Template field 'preview.swatches' exceeds maximum of {MAX_SWATCHES} items."
        ));
    }
    for (idx, swatch) in manifest.preview.swatches.iter().enumerate() {
        validate_safe_color(&format!("preview.swatches[{idx}]"), swatch)?;
    }
    if let Some(url) = manifest.preview.preview_image_url.as_deref() {
        validate_preview_image_ref("preview.previewImageUrl", url, false)?;
    }
    if let Some(images) = manifest.preview.preview_images.as_ref() {
        validate_preview_images_map("preview.previewImages", images)?;
    }
    if let Some(sha) = manifest.preview.preview_image_sha256.as_deref() {
        validate_preview_image_sha256("preview.previewImageSha256", sha)?;
    }
    if let Some(asset) = manifest.preview.preview_image_asset.as_deref() {
        validate_relative_raster_asset_path("preview.previewImageAsset", asset)?;
    }

    if let Some(radii) = &manifest.shapes.radius_overrides {
        validate_bounded_f32("shapes.radiusOverrides.xs", radii.xs, 0.0, 8.0)?;
        validate_bounded_f32("shapes.radiusOverrides.sm", radii.sm, 0.0, 10.0)?;
        validate_bounded_f32("shapes.radiusOverrides.control", radii.control, 0.0, 14.0)?;
        validate_bounded_f32("shapes.radiusOverrides.card", radii.card, 0.0, 20.0)?;
        validate_bounded_f32("shapes.radiusOverrides.dialog", radii.dialog, 0.0, 24.0)?;
    }

    if let Some(spacing) = &manifest.spacing {
        validate_bounded_f32("spacing.panelGapPx", spacing.panel_gap_px, 4.0, 24.0)?;
        validate_bounded_f32(
            "spacing.controlHeightSmPx",
            spacing.control_height_sm_px,
            22.0,
            30.0,
        )?;
        validate_bounded_f32(
            "spacing.controlHeightMdPx",
            spacing.control_height_md_px,
            28.0,
            36.0,
        )?;
        validate_bounded_f32(
            "spacing.controlHeightLgPx",
            spacing.control_height_lg_px,
            34.0,
            44.0,
        )?;
    }

    if manifest.layout.default_dock_panels.len() > MAX_DEFAULT_DOCK_PANELS {
        return Err(format!(
            "Template field 'layout.defaultDockPanels' exceeds maximum of {MAX_DEFAULT_DOCK_PANELS} items."
        ));
    }
    for panel_id in &manifest.layout.default_dock_panels {
        if !is_valid_template_slug(panel_id) || !is_known_dock_panel_id(panel_id) {
            return Err(format!(
                "Invalid panel id '{panel_id}' in 'layout.defaultDockPanels'."
            ));
        }
    }
    if let Some(proportions) = &manifest.layout.proportions {
        validate_bounded_f32(
            "layout.proportions.sidebarWidthPx",
            proportions.sidebar_width_px,
            180.0,
            360.0,
        )?;
        validate_bounded_f32(
            "layout.proportions.dockRatioPct",
            proportions.dock_ratio_pct,
            22.0,
            52.0,
        )?;
        validate_bounded_f32(
            "layout.proportions.bottomDockHeightPx",
            proportions.bottom_dock_height_px,
            200.0,
            420.0,
        )?;
    }
    if let Some(mods) = manifest.layout.recommended_mods.as_deref() {
        validate_recommended_mods_list("layout.recommendedMods", mods)?;
    }
    if let Some(regions_spec) = &manifest.layout.regions {
        if regions_spec.regions.is_empty() || regions_spec.regions.len() > MAX_LAYOUT_REGIONS {
            return Err(format!(
                "Template field 'layout.regions.regions' must contain between 1 and {MAX_LAYOUT_REGIONS} items."
            ));
        }
        for (idx, region) in regions_spec.regions.iter().enumerate() {
            validate_bounded_f32(
                &format!("layout.regions.regions[{idx}].weight"),
                region.weight,
                10.0,
                90.0,
            )?;
            if let Some(panel_ids) = region.panel_ids.as_deref() {
                if panel_ids.len() > MAX_DEFAULT_DOCK_PANELS {
                    return Err(format!(
                        "Template field 'layout.regions.regions[{idx}].panelIds' exceeds maximum of {MAX_DEFAULT_DOCK_PANELS} items."
                    ));
                }
                for panel_id in panel_ids {
                    if !is_valid_template_slug(panel_id) || !is_known_dock_panel_id(panel_id) {
                        return Err(format!(
                            "Invalid panel id '{panel_id}' in 'layout.regions.regions[{idx}].panelIds'."
                        ));
                    }
                }
            }
        }
    }

    if let Some(drawer) = &manifest.layout.bottom_drawer {
        validate_bottom_drawer("layout.bottomDrawer", drawer)?;
    }
    if let Some(comp) = &manifest.layout.shell_composition {
        validate_shell_composition("layout.shellComposition", comp)?;
    }
    if let Some(surface_tree) = &manifest.layout.surface_tree {
        validate_surface_tree("layout.surfaceTree", surface_tree)?;
    }
    if let Some(options) = manifest.options.as_deref() {
        validate_options(options)?;
    }
    if let Some(slots) = &manifest.slots {
        if let Some(variant) = slots.subagent_visualizer.as_deref() {
            if !matches!(variant, "default" | "tactical-cards" | "compact-telemetry") {
                return Err(format!(
                    "Invalid slots.subagentVisualizer '{variant}' (expected default, tactical-cards, or compact-telemetry)."
                ));
            }
        }
        if let Some(variant) = slots.chat_composer.as_deref() {
            if !matches!(variant, "default" | "floating-island" | "command-strip") {
                return Err(format!(
                    "Invalid slots.chatComposer '{variant}' (expected default, floating-island, or command-strip)."
                ));
            }
        }
        if let Some(variant) = slots.quotas_visualizer.as_deref() {
            if !matches!(variant, "bars" | "radial-gauges" | "compact-hud") {
                return Err(format!(
                    "Invalid slots.quotasVisualizer '{variant}' (expected bars, radial-gauges, or compact-hud)."
                ));
            }
        }
    }

    if let Some(theme) = &manifest.theme_defaults {
        if let Some(mode) = theme.appearance_mode.as_deref() {
            if !matches!(mode, "dark" | "light" | "system") {
                return Err(format!(
                    "Invalid themeDefaults.appearanceMode '{mode}' (expected dark, light, or system)."
                ));
            }
        }
        if let Some(id) = theme.dark_theme_id.as_deref() {
            if !is_valid_template_slug(id) {
                return Err(format!("Invalid themeDefaults.darkThemeId '{id}'."));
            }
        }
        if let Some(id) = theme.light_theme_id.as_deref() {
            if !is_valid_template_slug(id) {
                return Err(format!("Invalid themeDefaults.lightThemeId '{id}'."));
            }
        }
        if let Some(c) = theme.accent.as_deref() {
            validate_safe_color("themeDefaults.accent", c)?;
        }
        if let Some(c) = theme.surface.as_deref() {
            validate_safe_color("themeDefaults.surface", c)?;
        }
        if let Some(c) = theme.ink.as_deref() {
            validate_safe_color("themeDefaults.ink", c)?;
        }
        if let Some(c) = theme.diff_added.as_deref() {
            validate_safe_color("themeDefaults.diffAdded", c)?;
        }
        if let Some(c) = theme.diff_removed.as_deref() {
            validate_safe_color("themeDefaults.diffRemoved", c)?;
        }
        validate_bounded_f32("themeDefaults.surfaceOpacity", theme.surface_opacity, 0.0, 100.0)?;
        validate_bounded_f32("themeDefaults.surfaceBlur", theme.surface_blur, 0.0, 64.0)?;
        validate_bounded_f32("themeDefaults.surfaceContrast", theme.surface_contrast, 0.0, 100.0)?;
        if let Some(preset) = theme.backdrop_preset.as_deref() {
            if !is_valid_template_slug(preset) {
                return Err(format!("Invalid themeDefaults.backdropPreset '{preset}'."));
            }
        }
        if let Some(font) = theme.ui_font.as_deref() {
            validate_safe_text("themeDefaults.uiFont", font, 128, false)?;
        }
        if let Some(font) = theme.code_font.as_deref() {
            validate_safe_text("themeDefaults.codeFont", font, 128, false)?;
        }
    }

    if let Some(assets) = &manifest.assets {
        if let Some(path) = assets.preview_image.as_deref() {
            validate_relative_raster_asset_path("assets.previewImage", path)?;
        }
        if let Some(path) = assets.backdrop_image.as_deref() {
            validate_relative_raster_asset_path("assets.backdropImage", path)?;
        }
        if let Some(path) = assets.thumbnail.as_deref() {
            validate_relative_raster_asset_path("assets.thumbnail", path)?;
        }
    }

    Ok(())
}

pub fn parse_and_validate_manifest(
    bytes: &[u8],
    allow_reserved_default: bool,
) -> Result<KiteTemplateManifest, String> {
    if bytes.is_empty() {
        return Err("Template manifest is empty.".to_string());
    }
    if bytes.len() > MAX_MANIFEST_BYTES {
        return Err(format!(
            "Template manifest exceeds maximum allowed size ({MAX_MANIFEST_BYTES} bytes)."
        ));
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|err| format!("Template manifest is not valid UTF-8: {err}"))?;
    let mut manifest: KiteTemplateManifest = serde_json::from_str(text)
        .map_err(|err| format!("Invalid template.json manifest: {err}"))?;
    validate_manifest(&manifest, allow_reserved_default)?;
    normalize_dock_panel_list(&mut manifest.layout.default_dock_panels);
    if let Some(drawer) = &mut manifest.layout.bottom_drawer {
        if let Some(panels) = &mut drawer.default_panels {
            normalize_dock_panel_list(panels);
        }
    }
    if let Some(options) = &mut manifest.options {
        for opt in options {
            if let Some(patch) = &mut opt.true_patch {
                normalize_layout_patch_panels(patch);
            }
            if let Some(patch) = &mut opt.false_patch {
                normalize_layout_patch_panels(patch);
            }
            if let Some(choices) = &mut opt.choices {
                for choice in choices {
                    normalize_layout_patch_panels(&mut choice.patch);
                }
            }
        }
    }
    if let Some(regions_spec) = &mut manifest.layout.regions {
        for region in &mut regions_spec.regions {
            if let Some(panel_ids) = &mut region.panel_ids {
                normalize_dock_panel_list(panel_ids);
            }
        }
    }
    Ok(manifest)
}

#[cfg(test)]
mod slot_tests {
    use super::*;
    use serde_json::json;

    fn minimal_manifest_with_slots(
        sidebar_variant: Option<&str>,
        slots: Option<serde_json::Value>,
    ) -> serde_json::Value {
        let mut layout = json!({
            "sidebarPosition": "left",
            "dockPosition": "right",
            "defaultDockPanels": ["dashboard", "quotas", "skills"]
        });
        if let Some(sv) = sidebar_variant {
            layout["sidebarVariant"] = json!(sv);
        }

        let mut manifest = json!({
            "schemaVersion": 1,
            "id": "slot-pack",
            "name": "Slot Pack",
            "version": "1.0.0",
            "description": "Tests optional sidebarVariant and slots schema extensions.",
            "preview": {
                "wireframe": {
                    "surfaceStyle": "islands"
                },
                "swatches": ["#090a0c", "#5c8fff"]
            },
            "shapes": {
                "radiusPreset": "soft",
                "borderProfile": "hairline"
            },
            "density": "balanced",
            "surfaceStyle": {
                "chrome": "islands",
                "tabStrip": "pills"
            },
            "iconProfile": "lucide-default",
            "layout": layout
        });
        if let Some(s) = slots {
            manifest["slots"] = s;
        }
        manifest
    }

    #[test]
    fn parses_optional_sidebar_variant_and_slots() {
        let legacy = minimal_manifest_with_slots(None, None);
        let parsed_legacy =
            parse_and_validate_manifest(&serde_json::to_vec(&legacy).unwrap(), false)
                .expect("legacy manifest without slots/sidebarVariant remains valid");
        assert_eq!(parsed_legacy.layout.sidebar_variant, None);
        assert_eq!(parsed_legacy.slots, None);

        let extended = minimal_manifest_with_slots(
            Some("compact-rail"),
            Some(json!({
                "subagentVisualizer": "tactical-cards",
                "chatComposer": "floating-island",
                "quotasVisualizer": "radial-gauges"
            })),
        );
        let parsed_ext =
            parse_and_validate_manifest(&serde_json::to_vec(&extended).unwrap(), false)
                .expect("extended manifest with sidebarVariant and slots parses");
        assert_eq!(
            parsed_ext.layout.sidebar_variant,
            Some(SidebarVariant::CompactRail)
        );
        let slots = parsed_ext.slots.expect("slots present");
        assert_eq!(
            slots.subagent_visualizer.as_deref(),
            Some("tactical-cards")
        );
        assert_eq!(slots.chat_composer.as_deref(), Some("floating-island"));
        assert_eq!(slots.quotas_visualizer.as_deref(), Some("radial-gauges"));
    }

    #[test]
    fn rejects_invalid_slot_variants_and_unknown_slot_keys() {
        let bad_subagents = minimal_manifest_with_slots(
            Some("full"),
            Some(json!({ "subagentVisualizer": "unknown-view" })),
        );
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_subagents).unwrap(), false)
                .is_err()
        );

        let bad_composer = minimal_manifest_with_slots(
            None,
            Some(json!({ "chatComposer": "floating-bar" })),
        );
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_composer).unwrap(), false)
                .is_err()
        );

        let bad_quotas = minimal_manifest_with_slots(
            None,
            Some(json!({ "quotasVisualizer": "pie-chart" })),
        );
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_quotas).unwrap(), false)
                .is_err()
        );

        let unknown_slot_key = minimal_manifest_with_slots(
            None,
            Some(json!({ "customCss": "body{}" })),
        );
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&unknown_slot_key).unwrap(), false)
                .is_err()
        );
    }

    #[test]
    fn accepts_terminal_panel_aliases_legacy_dashboard_and_subagents_and_rejects_unknown_panels() {
        assert!(KNOWN_DOCK_PANEL_IDS.contains(&"terminal"));
        assert!(is_known_dock_panel_id("terminal"));
        assert!(is_known_dock_panel_id("dashboard"));
        assert!(is_known_dock_panel_id("subagents"));
        assert_eq!(normalize_dock_panel_id("dashboard"), "agents");
        assert_eq!(normalize_dock_panel_id("subagents"), "agents");
        assert!(!is_known_dock_panel_id("unknown-panel"));

        let mut with_terminal_and_legacy = minimal_manifest_with_slots(None, None);
        with_terminal_and_legacy["layout"]["defaultDockPanels"] =
            json!(["dashboard", "terminal", "subagents", "agents", "files"]);
        with_terminal_and_legacy["layout"]["regions"] = json!({
            "direction": "col",
            "regions": [
                { "role": "main-stage", "weight": 70 },
                { "role": "bottom-drawer", "weight": 30, "panelIds": ["subagents", "terminal", "dashboard", "diffs"] }
            ]
        });

        let parsed = parse_and_validate_manifest(
            &serde_json::to_vec(&with_terminal_and_legacy).unwrap(),
            false,
        )
        .expect("terminal and legacy dashboard/subagents aliases should validate");
        assert_eq!(
            parsed.layout.default_dock_panels,
            vec!["agents", "terminal", "files"]
        );
        let region_panels = parsed
            .layout
            .regions
            .as_ref()
            .and_then(|r| r.regions.get(1))
            .and_then(|item| item.panel_ids.as_ref())
            .expect("bottom-drawer region panels present");
        assert_eq!(region_panels, &vec!["agents", "terminal", "diffs"]);

        // Unknown panel IDs must be rejected in both defaultDockPanels and regions[*].panelIds
        let mut bad_default_panel = minimal_manifest_with_slots(None, None);
        bad_default_panel["layout"]["defaultDockPanels"] = json!(["agents", "unknown-panel"]);
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_default_panel).unwrap(), false)
                .is_err()
        );

        let mut bad_region_panel = minimal_manifest_with_slots(None, None);
        bad_region_panel["layout"]["regions"] = json!({
            "direction": "row",
            "regions": [
                { "role": "right-dock", "weight": 35, "panelIds": ["terminal", "not-a-known-panel"] }
            ]
        });
        assert!(
            parse_and_validate_manifest(&serde_json::to_vec(&bad_region_panel).unwrap(), false)
                .is_err()
        );
    }
}
