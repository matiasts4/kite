use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};

pub(crate) const MAX_ITEMS_PER_AGENT: usize = 250;
pub(crate) const MAX_TITLE_CHARS: usize = 240;
pub(crate) const MAX_DESCRIPTION_CHARS: usize = 4000;
pub(crate) const MAX_QUESTION_CHARS: usize = 2000;
pub(crate) const MAX_ANSWER_CHARS: usize = 4000;
pub(crate) const MAX_NOTE_CHARS: usize = 2000;
pub(crate) const MAX_URL_CHARS: usize = 2048;
pub(crate) const MAX_OPTIONS_PER_ITEM: usize = 12;
pub(crate) const DAY_MS: i64 = 86_400_000;
pub(crate) const MAX_SNOOZE_MS: i64 = 366 * DAY_MS;
pub const DEFAULT_STALE_DAYS: u32 = 5;

static ITEMS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub(crate) fn items_lock() -> &'static Mutex<()> {
    ITEMS_LOCK.get_or_init(|| Mutex::new(()))
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub const VALID_STATUSES: &[&str] = &[
    "planned",
    "working",
    "waiting",
    "needs_you",
    "done",
    "canceled",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkItemOption {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkItem {
    pub id: String,
    pub agent_id: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    pub status: String,
    #[serde(default)]
    pub question: Option<String>,
    #[serde(default)]
    pub options: Vec<AgentWorkItemOption>,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub selected_option_id: Option<String>,
    #[serde(default)]
    pub wait_note: Option<String>,
    #[serde(default)]
    pub linked_thread_id: Option<String>,
    #[serde(default)]
    pub linked_dispatch_id: Option<String>,
    #[serde(default)]
    pub external_url: Option<String>,
    #[serde(default)]
    pub snooze_until_unix_ms: Option<i64>,
    #[serde(default)]
    pub gate_kind: Option<String>,
    #[serde(default)]
    pub approval_request_id: Option<String>,
    #[serde(default)]
    pub linked_routine_id: Option<String>,
    #[serde(default)]
    pub linked_campaign_id: Option<String>,
    #[serde(default)]
    pub sensitive_modules: Vec<String>,
    #[serde(default)]
    pub target_paths: Vec<String>,
    #[serde(default)]
    pub command_preview: Option<String>,
    #[serde(default)]
    pub diff_stat: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deciding_layer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deciding_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_clamp_notice: Option<String>,
    pub version: u64,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
    #[serde(default)]
    pub answered_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkItemsStore {
    #[serde(default)]
    pub items: Vec<AgentWorkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentItemsRailSummary {
    pub needs_you_count: usize,
    pub snoozed_count: usize,
    pub active_item_count: usize,
    pub working_count: usize,
    pub waiting_count: usize,
    pub planned_count: usize,
    pub done_count: usize,
    #[serde(default)]
    pub stale_count: usize,
    #[serde(default)]
    pub sensitive_approval_count: usize,
    #[serde(default)]
    pub sensitive_modules: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ApprovalGateDecisionMeta {
    pub deciding_layer: Option<String>,
    pub deciding_label: Option<String>,
    pub decision_reason: Option<String>,
    pub provider_clamp_notice: Option<String>,
}

impl ApprovalGateDecisionMeta {
    pub fn from_resolution(resolution: &crate::autonomy::AutonomyResolution) -> Self {
        Self {
            deciding_layer: Some(resolution.deciding_layer.as_str().to_string()),
            deciding_label: Some(resolution.deciding_label.clone()),
            decision_reason: Some(resolution.reason.clone()),
            provider_clamp_notice: if resolution.provider_clamped {
                resolution.provider_clamp_notice.clone()
            } else {
                None
            },
        }
    }
}

#[derive(Debug, Clone)]
pub struct SensitiveApprovalWorkItemRequest {
    pub agent_id: String,
    pub gate_kind: String,
    pub title: String,
    pub description: Option<String>,
    pub question: Option<String>,
    pub linked_thread_id: Option<String>,
    pub approval_request_id: Option<String>,
    pub linked_routine_id: Option<String>,
    pub sensitive_modules: Vec<String>,
    pub target_paths: Vec<String>,
    pub command_preview: Option<String>,
    pub diff_stat: Option<String>,
    pub worktree_branch: Option<String>,
    pub worktree_path: Option<String>,
}

#[derive(Debug, Default)]
pub(crate) struct GateExecutionOutcome {
    pub(crate) next_status: Option<String>,
    pub(crate) live_decision: Option<crate::chat::ApprovalDecision>,
    pub(crate) merge_sha: Option<String>,
    pub(crate) commit_sha: Option<String>,
    pub(crate) campaign_started: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ApplyOrDiscard {
    Apply,
    Discard,
}

pub(crate) fn validate_agent_id(agent_id: &str) -> Result<String, String> {
    let trimmed = agent_id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(':')
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err("Invalid agentId.".to_string());
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_status(status: &str) -> Result<String, String> {
    let normalized = status.trim().to_ascii_lowercase();
    if VALID_STATUSES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(format!("Invalid work item status: {status}"))
    }
}

pub(crate) fn clamp_trimmed(raw: &str, max_chars: usize) -> String {
    raw.trim().chars().take(max_chars).collect()
}

pub(crate) fn clamp_optional(raw: Option<&str>, max_chars: usize) -> Option<String> {
    raw.map(|s| clamp_trimmed(s, max_chars))
        .filter(|s| !s.is_empty())
}

pub(crate) fn parse_string_vec(raw: Option<&Value>, max_items: usize, max_chars: usize) -> Vec<String> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in arr.iter().take(max_items) {
        if let Some(s) = entry
            .as_str()
            .map(|v| clamp_trimmed(v, max_chars))
            .filter(|v| !v.is_empty())
        {
            if !out.iter().any(|existing| existing == &s) {
                out.push(s);
            }
        }
    }
    out
}

pub(crate) fn clean_tid(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim()
}

pub(crate) fn version_conflict_error(expected: u64, current: u64) -> String {
    json!({
        "code": "version_conflict",
        "message": format!("Work item was modified concurrently (expected version {expected}, current version {current})."),
        "expectedVersion": expected,
        "currentVersion": current,
    })
    .to_string()
}

pub(crate) fn parse_options(raw: Option<&Value>) -> Vec<AgentWorkItemOption> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .take(MAX_OPTIONS_PER_ITEM)
        .enumerate()
        .filter_map(|(idx, entry)| {
            let label = entry
                .get("label")
                .and_then(Value::as_str)
                .map(|s| clamp_trimmed(s, MAX_TITLE_CHARS))
                .filter(|s| !s.is_empty())?;
            let id = entry
                .get("id")
                .and_then(Value::as_str)
                .map(|s| clamp_trimmed(s, 64))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("opt-{}", idx + 1));
            let description = clamp_optional(
                entry.get("description").and_then(Value::as_str),
                MAX_DESCRIPTION_CHARS,
            );
            let recommended = entry
                .get("recommended")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Some(AgentWorkItemOption {
                id,
                label,
                description,
                recommended,
            })
        })
        .collect()
}

pub(crate) fn get_field<'a>(req: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    req.get(camel).or_else(|| req.get(snake))
}

pub(crate) fn extract_agent_id(req: &Value) -> Result<String, String> {
    let raw = get_field(req, "agentId", "agent_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    validate_agent_id(raw)
}

pub(crate) fn extract_expected_version(req: &Value) -> Option<u64> {
    req.get("expectedVersion")
        .or_else(|| req.get("expected_version"))
        .or_else(|| req.get("version"))
        .and_then(Value::as_u64)
}

pub(crate) fn extract_item_id(req: &Value) -> Result<String, String> {
    req.get("itemId")
        .or_else(|| req.get("item_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .ok_or_else(|| "itemId is required.".to_string())
}
