//! Unified Inline Interactive Surfaces engine for `kite-show`.
//!
//! Covers all 12 surface kinds (`diagram`, `sequence`, `erd`, `state`, `timeline`,
//! `table`, `form`, `checklist`, `kanban`, `chart`, `review`, `html`), strict
//! normalization, incremental patching, workspace-confined code references,
//! structured model summaries, optimistic-version user events, and `Agent UI` mode.

pub mod canvas_kinds;
pub mod diagram;
pub mod erd;
pub mod events;
pub mod mode;
pub mod panels;
pub mod panels_extra;
pub mod review_diff;
pub mod state_timeline;

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::types::ShowViewSpec;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceKind {
    Diagram,
    Sequence,
    Erd,
    State,
    Timeline,
    Table,
    Form,
    Checklist,
    Kanban,
    Chart,
    Review,
    Html,
}

impl SurfaceKind {
    pub const ALL: &'static [SurfaceKind] = &[
        Self::Diagram,
        Self::Sequence,
        Self::Erd,
        Self::State,
        Self::Timeline,
        Self::Table,
        Self::Form,
        Self::Checklist,
        Self::Kanban,
        Self::Chart,
        Self::Review,
        Self::Html,
    ];

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Diagram => "diagram",
            Self::Sequence => "sequence",
            Self::Erd => "erd",
            Self::State => "state",
            Self::Timeline => "timeline",
            Self::Table => "table",
            Self::Form => "form",
            Self::Checklist => "checklist",
            Self::Kanban => "kanban",
            Self::Chart => "chart",
            Self::Review => "review",
            Self::Html => "html",
        }
    }

    pub fn noun(&self) -> &'static str {
        match self {
            Self::Diagram => "diagram",
            Self::Sequence => "sequence diagram",
            Self::Erd => "ERD",
            Self::State => "state diagram",
            Self::Timeline => "timeline",
            Self::Table => "table",
            Self::Form => "form",
            Self::Checklist => "checklist",
            Self::Kanban => "kanban board",
            Self::Chart => "chart",
            Self::Review => "code review",
            Self::Html => "interactive HTML surface",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "diagram" => Some(Self::Diagram),
            "sequence" => Some(Self::Sequence),
            "erd" => Some(Self::Erd),
            "state" => Some(Self::State),
            "timeline" => Some(Self::Timeline),
            "table" => Some(Self::Table),
            "form" => Some(Self::Form),
            "checklist" => Some(Self::Checklist),
            "kanban" => Some(Self::Kanban),
            "chart" => Some(Self::Chart),
            "review" => Some(Self::Review),
            "html" => Some(Self::Html),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceAction {
    Show,
    Update,
    Close,
}

impl SurfaceAction {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Show => "show",
            Self::Update => "update",
            Self::Close => "close",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "show" | "create" => Some(Self::Show),
            "update" | "patch" => Some(Self::Update),
            "close" => Some(Self::Close),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceColor {
    Blue,
    Green,
    Yellow,
    Red,
    Purple,
    Teal,
    Pink,
    Gold,
    Gray,
}

impl SurfaceColor {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Blue => "blue",
            Self::Green => "green",
            Self::Yellow => "yellow",
            Self::Red => "red",
            Self::Purple => "purple",
            Self::Teal => "teal",
            Self::Pink => "pink",
            Self::Gold => "gold",
            Self::Gray => "gray",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "blue" => Some(Self::Blue),
            "green" => Some(Self::Green),
            "yellow" | "orange" | "amber" => Some(Self::Yellow),
            "red" => Some(Self::Red),
            "purple" | "violet" | "indigo" => Some(Self::Purple),
            "teal" | "cyan" | "aqua" => Some(Self::Teal),
            "pink" | "magenta" | "rose" => Some(Self::Pink),
            "gold" => Some(Self::Gold),
            "gray" | "grey" | "slate" | "neutral" => Some(Self::Gray),
            _ => None,
        }
    }
}

pub const CURATED_LUCIDE_ICONS: &[&str] = &[
    "activity",
    "alert-circle",
    "alert-triangle",
    "archive",
    "arrow-left-right",
    "arrow-right",
    "bar-chart-3",
    "bell",
    "blocks",
    "book-open",
    "bot",
    "box",
    "braces",
    "branch",
    "briefcase",
    "bug",
    "building-2",
    "calendar",
    "check",
    "check-circle-2",
    "check-square",
    "chevron-right",
    "circle",
    "circle-dot",
    "clipboard-list",
    "clock",
    "cloud",
    "cloud-download",
    "cloud-upload",
    "code",
    "code-2",
    "cog",
    "command",
    "compass",
    "container",
    "cpu",
    "credit-card",
    "database",
    "download",
    "edit-3",
    "external-link",
    "eye",
    "file",
    "file-code",
    "file-diff",
    "file-json",
    "file-text",
    "filter",
    "fingerprint-pattern",
    "flame",
    "folder",
    "folder-git-2",
    "gauge",
    "git-branch",
    "git-commit-horizontal",
    "git-merge",
    "git-pull-request",
    "globe",
    "grid",
    "hard-drive",
    "hash",
    "heart-pulse",
    "history",
    "home",
    "inbox",
    "info",
    "kanban",
    "key",
    "key-round",
    "laptop",
    "layers",
    "layout-dashboard",
    "layout-grid",
    "line-chart",
    "link",
    "list",
    "list-checks",
    "lock",
    "log-in",
    "log-out",
    "mail",
    "map",
    "message-square",
    "milestone",
    "monitor",
    "network",
    "package",
    "palette",
    "paperclip",
    "pie-chart",
    "play",
    "plug",
    "puzzle",
    "radio",
    "refresh-cw",
    "rocket",
    "route",
    "save",
    "search",
    "send",
    "server",
    "settings",
    "share-2",
    "shield",
    "shield-alert",
    "shield-check",
    "sliders-horizontal",
    "smartphone",
    "sparkles",
    "square-function",
    "star",
    "sticky-note",
    "table",
    "tag",
    "terminal",
    "timer",
    "trash-2",
    "trending-up",
    "unlock",
    "upload",
    "user",
    "users",
    "webhook",
    "workflow",
    "wrench",
    "x-circle",
    "zap",
];

pub fn normalize_icon(raw: &str) -> Option<&'static str> {
    let cleaned = raw
        .trim()
        .to_ascii_lowercase()
        .replace('_', "-")
        .replace(' ', "-");
    let stripped = cleaned.strip_prefix("lucide:").unwrap_or(&cleaned);
    let aliased = match stripped {
        "db" | "postgres" | "postgresql" | "mysql" | "sqlite" | "sql" | "mongo" | "mongodb" => {
            "database"
        }
        "redis" | "cache" | "memcached" | "fast" | "lightning" => "zap",
        "api" | "service" | "backend" | "microservice" | "host" => "server",
        "k8s" | "kubernetes" | "docker" | "pod" => "container",
        "ai" | "llm" | "model" | "agent" | "magic" => "sparkles",
        "lambda" | "fn" | "func" | "function" | "serverless" => "square-function",
        "auth" | "fingerprint" | "biometric" | "oauth" | "sso" => "fingerprint-pattern",
        "web" | "browser" | "internet" | "cdn" | "dns" => "globe",
        "s3" | "bucket" | "storage" | "blob" | "object-storage" => "archive",
        "queue" | "kafka" | "sqs" | "mq" | "broker" | "pubsub" | "stream" => "layers",
        "email" | "smtp" => "mail",
        "person" | "client" | "customer" => "user",
        "team" | "org" | "group" => "users",
        "secret" | "tls" | "ssl" | "encrypt" => "lock",
        "firewall" | "waf" | "security" => "shield",
        "repo" | "source" => "code",
        "git" => "git-branch",
        "cli" | "shell" | "console" => "terminal",
        "doc" | "docs" | "document" => "file-text",
        "dir" | "directory" => "folder",
        "chart" | "metrics" | "analytics" => "bar-chart-3",
        "cron" | "schedule" => "clock",
        "alert" | "notify" | "notification" => "bell",
        "query" | "find" => "search",
        "config" | "configuration" => "settings",
        "aws" | "gcp" | "azure" => "cloud",
        "compute" | "worker" | "processor" => "cpu",
        "mesh" | "vpc" | "gateway" | "router" => "network",
        "hook" => "webhook",
        "token" => "key",
        "issue" => "bug",
        "ok" | "pass" | "success" => "check-circle-2",
        "warn" | "warning" | "risk" => "alert-triangle",
        "error" | "fail" | "failed" => "x-circle",
        "url" => "link",
        "mobile" | "phone" => "smartphone",
        "desktop" | "screen" | "ui" => "monitor",
        "note" | "memo" => "sticky-note",
        "disk" | "volume" => "hard-drive",
        "deploy" | "release" => "rocket",
        other => other,
    };
    CURATED_LUCIDE_ICONS
        .iter()
        .copied()
        .find(|&icon| icon == aliased)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeRef {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u32>,
}

fn is_windows_drive_path(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'/'
}

fn normalize_slash_path(raw: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("file://") {
        // file:///C:/foo -> C:/foo, file:///usr/foo -> /usr/foo
        if let Some(after_slash) = rest.strip_prefix('/') {
            if is_windows_drive_path(after_slash) {
                s = after_slash.to_string();
            } else {
                s = rest.to_string();
            }
        } else {
            s = rest.to_string();
        }
    }
    s
}

fn confine_ref_path(
    raw_path: &str,
    workspace_root: Option<&Path>,
    ptr: &str,
) -> Result<String, String> {
    if raw_path.contains('\0') {
        return Err(format!("at {ptr}: ref path contains NUL byte"));
    }
    let normalized = normalize_slash_path(raw_path);
    if normalized.is_empty() {
        return Err(format!("at {ptr}: ref path cannot be empty"));
    }
    if normalized.starts_with("//") {
        return Err(format!("at {ptr}: UNC paths are not allowed in code refs"));
    }
    // Check traversal segments before or after stripping workspace prefix.
    for seg in normalized.split('/') {
        if seg == ".." {
            return Err(format!(
                "at {ptr}: path traversal ('..') is not allowed in code refs"
            ));
        }
    }

    let is_abs = normalized.starts_with('/') || is_windows_drive_path(&normalized);
    let relative = if is_abs {
        let Some(root) = workspace_root else {
            return Err(format!(
                "at {ptr}: absolute path '{normalized}' is not allowed without a workspace root"
            ));
        };
        let root_norm = root
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_string();
        let norm_trimmed = normalized.trim_end_matches('/');
        let (cmp_path, cmp_root) = if cfg!(windows) || is_windows_drive_path(&normalized) {
            (
                norm_trimmed.to_ascii_lowercase(),
                root_norm.to_ascii_lowercase(),
            )
        } else {
            (norm_trimmed.to_string(), root_norm.clone())
        };
        if cmp_path == cmp_root {
            return Err(format!("at {ptr}: ref path must point to a file inside the workspace"));
        }
        let prefix = format!("{cmp_root}/");
        if !cmp_path.starts_with(&prefix) {
            return Err(format!(
                "at {ptr}: ref path '{normalized}' escapes the workspace root"
            ));
        }
        norm_trimmed[root_norm.len() + 1..].to_string()
    } else {
        normalized
            .trim_start_matches("./")
            .trim_start_matches('/')
            .to_string()
    };

    let clean_segs: Vec<&str> = relative
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    if clean_segs.is_empty() || clean_segs.contains(&"..") {
        return Err(format!("at {ptr}: invalid ref path '{raw_path}'"));
    }
    Ok(clean_segs.join("/"))
}

fn split_shorthand_ref(raw: &str) -> (&str, Option<u32>, Option<u32>) {
    // Handle "path:line" or "path:line-end" carefully so Windows "C:/foo:10-20" works.
    let trimmed = raw.trim();
    if let Some(colon_idx) = trimmed.rfind(':') {
        // Don't split on Windows drive letter "C:/..."
        let is_drive_colon = colon_idx == 1
            && trimmed
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic);
        let is_scheme_colon = trimmed[..colon_idx].ends_with("file");
        if !is_drive_colon && !is_scheme_colon {
            let suffix = &trimmed[colon_idx + 1..];
            if let Some((start_s, end_s)) = suffix.split_once('-') {
                if let (Ok(s), Ok(e)) = (start_s.parse::<u32>(), end_s.parse::<u32>()) {
                    return (&trimmed[..colon_idx], Some(s), Some(e));
                }
            } else if let Ok(s) = suffix.parse::<u32>() {
                return (&trimmed[..colon_idx], Some(s), None);
            }
        }
    }
    (trimmed, None, None)
}

pub fn parse_code_ref(
    val: &Value,
    workspace_root: Option<&Path>,
    ptr: &str,
) -> Result<Option<CodeRef>, String> {
    if val.is_null() {
        return Ok(None);
    }
    let (raw_path, line, end_line) = if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let (p, l, e) = split_shorthand_ref(trimmed);
        (p.to_string(), l, e)
    } else if let Some(obj) = val.as_object() {
        let path = obj
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("at {ptr}/path: expected non-empty string"))?
            .to_string();
        let line = match obj.get("line") {
            None | Some(Value::Null) => None,
            Some(v) => {
                let n = v
                    .as_u64()
                    .ok_or_else(|| format!("at {ptr}/line: expected positive integer"))?;
                Some(u32::try_from(n).map_err(|_| format!("at {ptr}/line: line out of range"))?)
            }
        };
        let end_line = match obj.get("endLine").or_else(|| obj.get("end_line")) {
            None | Some(Value::Null) => None,
            Some(v) => {
                let n = v
                    .as_u64()
                    .ok_or_else(|| format!("at {ptr}/endLine: expected positive integer"))?;
                Some(
                    u32::try_from(n)
                        .map_err(|_| format!("at {ptr}/endLine: endLine out of range"))?,
                )
            }
        };
        (path, line, end_line)
    } else {
        return Err(format!(
            "at {ptr}: expected code ref string \"path[:line[-end]]\" or object {{path, line?, endLine?}}"
        ));
    };

    let path = confine_ref_path(&raw_path, workspace_root, ptr)?;
    if let Some(l) = line {
        if l == 0 {
            return Err(format!("at {ptr}/line: line must be >= 1"));
        }
    }
    if let Some(e) = end_line {
        if e == 0 {
            return Err(format!("at {ptr}/endLine: endLine must be >= 1"));
        }
        if let Some(l) = line {
            if e < l {
                return Err(format!(
                    "at {ptr}/endLine: endLine ({e}) cannot be less than line ({l})"
                ));
            }
        }
    }

    Ok(Some(CodeRef {
        path,
        line,
        end_line,
    }))
}

fn default_event_op() -> String {
    "edit".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceEventRequest {
    pub thread_id: String,
    pub pane: String,
    #[serde(default = "default_event_op")]
    pub op: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec: Option<Value>,
    #[serde(default)]
    pub summary: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceEventRecord {
    pub id: String,
    pub at: u64,
    pub version: u32,
    pub op: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub summary: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub prompt: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceEventResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict: Option<bool>,
    pub current_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formatted_prompt: Option<String>,
    #[serde(default)]
    pub delivered_to_thread: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<ShowViewSpec>,
}

/// Detects whether a `kite_show` payload uses the unified surface contract
/// (`action: show|update|close` OR `kind` + `spec` without `blocks`).
pub fn is_unified_surface_payload(input: &Value) -> bool {
    let Some(obj) = input.as_object() else {
        return false;
    };
    if obj.get("blocks").and_then(Value::as_array).is_some() {
        return false;
    }
    if obj
        .get("action")
        .and_then(Value::as_str)
        .is_some_and(|a| SurfaceAction::parse(a).is_some())
    {
        return true;
    }
    obj.get("kind").is_some() && (obj.get("spec").is_some() || obj.get("patch").is_some())
}

pub(crate) fn req_str(
    obj: &Map<String, Value>,
    key: &str,
    ptr: &str,
) -> Result<String, String> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("at {ptr}: expected non-empty string"))?;
    Ok(s.to_string())
}

pub(crate) fn opt_str(
    obj: &Map<String, Value>,
    key: &str,
    ptr: &str,
) -> Result<Option<String>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| format!("at {ptr}: expected string"))?
                .trim();
            if s.is_empty() {
                Ok(None)
            } else {
                Ok(Some(s.to_string()))
            }
        }
    }
}

pub(crate) fn opt_f64(
    obj: &Map<String, Value>,
    key: &str,
    ptr: &str,
) -> Result<Option<f64>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v
                .as_f64()
                .filter(|n| n.is_finite())
                .ok_or_else(|| format!("at {ptr}: expected finite number"))?;
            Ok(Some(n))
        }
    }
}

pub(crate) fn opt_bool(
    obj: &Map<String, Value>,
    key: &str,
    ptr: &str,
) -> Result<Option<bool>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_bool()
            .map(Some)
            .ok_or_else(|| format!("at {ptr}: expected boolean")),
    }
}

pub(crate) fn parse_color_field(
    obj: &Map<String, Value>,
    key: &str,
    ptr: &str,
) -> Result<Option<String>, String> {
    let Some(raw) = opt_str(obj, key, ptr)? else {
        return Ok(None);
    };
    let color = SurfaceColor::parse(&raw).ok_or_else(|| {
        format!(
            "at {ptr}: unknown color '{raw}'; expected one of blue, green, yellow, red, purple, teal, pink, gold, gray"
        )
    })?;
    Ok(Some(color.as_str().to_string()))
}

pub(crate) fn parse_icon_field(
    obj: &Map<String, Value>,
    key: &str,
    ptr: &str,
) -> Result<Option<String>, String> {
    let Some(raw) = opt_str(obj, key, ptr)? else {
        return Ok(None);
    };
    let icon = normalize_icon(&raw)
        .ok_or_else(|| format!("at {ptr}: unsupported icon '{raw}' (use a curated Lucide icon name)"))?;
    Ok(Some(icon.to_string()))
}

pub(crate) fn parse_ref_field(
    obj: &Map<String, Value>,
    workspace_root: Option<&Path>,
    ptr: &str,
) -> Result<Option<Value>, String> {
    let Some(val) = obj.get("ref") else {
        return Ok(None);
    };
    let parsed = parse_code_ref(val, workspace_root, ptr)?;
    Ok(parsed.map(|r| serde_json::to_value(r).unwrap_or(Value::Null)))
}

pub(crate) fn insert_opt(map: &mut Map<String, Value>, key: &str, val: Option<Value>) {
    if let Some(v) = val {
        map.insert(key.to_string(), v);
    }
}

pub(crate) fn insert_opt_str(map: &mut Map<String, Value>, key: &str, val: Option<String>) {
    if let Some(s) = val {
        map.insert(key.to_string(), Value::String(s));
    }
}

pub(crate) fn apply_nullable_field(
    target: &mut Map<String, Value>,
    patch: &Map<String, Value>,
    key: &str,
) {
    if let Some(val) = patch.get(key) {
        if val.is_null() {
            target.remove(key);
        } else {
            target.insert(key.to_string(), val.clone());
        }
    }
}

pub fn normalize_surface_spec(
    kind: SurfaceKind,
    raw: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    match kind {
        SurfaceKind::Diagram => diagram::normalize(raw, workspace_root),
        SurfaceKind::Sequence => canvas_kinds::normalize_sequence(raw, workspace_root),
        SurfaceKind::Erd => canvas_kinds::normalize_erd(raw, workspace_root),
        SurfaceKind::State => canvas_kinds::normalize_state(raw, workspace_root),
        SurfaceKind::Timeline => canvas_kinds::normalize_timeline(raw, workspace_root),
        SurfaceKind::Table => panels::normalize_table(raw, workspace_root),
        SurfaceKind::Form => panels::normalize_form(raw),
        SurfaceKind::Checklist => panels::normalize_checklist(raw, workspace_root),
        SurfaceKind::Kanban => panels::normalize_kanban(raw, workspace_root),
        SurfaceKind::Chart => panels::normalize_chart(raw),
        SurfaceKind::Review => review_diff::normalize_review(raw, workspace_root),
        SurfaceKind::Html => panels::normalize_html(raw),
    }
}

pub fn patch_surface_spec(
    kind: SurfaceKind,
    current_spec: &Value,
    patch: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    match kind {
        SurfaceKind::Diagram => diagram::patch(current_spec, patch, workspace_root),
        SurfaceKind::Sequence => canvas_kinds::patch_sequence(current_spec, patch, workspace_root),
        SurfaceKind::Erd => canvas_kinds::patch_erd(current_spec, patch, workspace_root),
        SurfaceKind::State => canvas_kinds::patch_state(current_spec, patch, workspace_root),
        SurfaceKind::Timeline => canvas_kinds::patch_timeline(current_spec, patch, workspace_root),
        SurfaceKind::Table => panels::patch_table(current_spec, patch, workspace_root),
        SurfaceKind::Form => panels::patch_form(current_spec, patch),
        SurfaceKind::Checklist => panels::patch_checklist(current_spec, patch, workspace_root),
        SurfaceKind::Kanban => panels::patch_kanban(current_spec, patch, workspace_root),
        SurfaceKind::Chart => panels::patch_chart(current_spec, patch),
        SurfaceKind::Review => review_diff::patch_review(current_spec, patch, workspace_root),
        SurfaceKind::Html => panels::patch_html(current_spec, patch),
    }
}

pub fn summarize_surface(
    kind: SurfaceKind,
    id: &str,
    title: &str,
    version: u32,
    spec: &Value,
) -> String {
    match kind {
        SurfaceKind::Diagram => diagram::summarize(id, title, version, spec),
        SurfaceKind::Sequence => canvas_kinds::summarize_sequence(id, title, version, spec),
        SurfaceKind::Erd => canvas_kinds::summarize_erd(id, title, version, spec),
        SurfaceKind::State => canvas_kinds::summarize_state(id, title, version, spec),
        SurfaceKind::Timeline => canvas_kinds::summarize_timeline(id, title, version, spec),
        SurfaceKind::Table => panels::summarize_table(id, title, version, spec),
        SurfaceKind::Form => panels::summarize_form(id, title, version, spec),
        SurfaceKind::Checklist => panels::summarize_checklist(id, title, version, spec),
        SurfaceKind::Kanban => panels::summarize_kanban(id, title, version, spec),
        SurfaceKind::Chart => panels::summarize_chart(id, title, version, spec),
        SurfaceKind::Review => review_diff::summarize_review(id, title, version, spec),
        SurfaceKind::Html => panels::summarize_html(id, title, version, spec),
    }
}
