//! Shared data types for the Interactive Show Canvas backend and Tauri IPC.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::surface::{SurfaceEventRecord, SurfaceKind};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShowPlacement {
    #[default]
    Inline,
    Right,
    Down,
    Zoomed,
    Browser,
}

impl ShowPlacement {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Inline => "inline",
            Self::Right => "right",
            Self::Down => "down",
            Self::Zoomed => "zoomed",
            Self::Browser => "browser",
        }
    }

    pub fn from_opt_str(raw: Option<&str>) -> Option<Self> {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            None | Some("") | Some("inline") => Some(Self::Inline),
            Some("right") => Some(Self::Right),
            Some("down") => Some(Self::Down),
            Some("zoomed") => Some(Self::Zoomed),
            Some("browser") => Some(Self::Browser),
            Some(_) => None,
        }
    }
}

fn default_view_version() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowViewSpec {
    pub pane: String,
    pub title: String,
    pub thread_id: String,
    #[serde(default)]
    pub placement: ShowPlacement,
    pub at: u64,
    pub updated_at: u64,
    #[serde(default = "default_view_version")]
    pub version: u32,
    #[serde(default = "default_view_version")]
    pub version_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blueprint_path: Option<String>,
    #[serde(default)]
    pub blocks: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_kind: Option<SurfaceKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_spec: Option<Value>,
    #[serde(default)]
    pub closed: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<SurfaceEventRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowViewVersionSummary {
    pub version: u32,
    pub title: String,
    pub updated_at: u64,
    pub block_count: usize,
    pub block_types: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowUpsertResult {
    pub view: ShowViewSpec,
    pub updated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blueprint_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_url: Option<String>,
    pub message: String,
    #[serde(default)]
    pub closed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_kind: Option<SurfaceKind>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowAnswerRequest {
    pub thread_id: String,
    pub pane: String,
    pub block_index: usize,
    pub answer_type: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowAnswerResult {
    pub formatted_prompt: String,
    pub delivered_to_thread: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery_note: Option<String>,
    pub view: ShowViewSpec,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowLogRunRequest {
    pub thread_id: String,
    pub pane: String,
    pub block_index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approve: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowLogOutput {
    pub approved: bool,
    pub requires_approval: bool,
    pub command: String,
    pub stdout: String,
    pub stderr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub ran_at_ms: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowBrowserExportResult {
    pub file_path: String,
    pub file_url: String,
}
