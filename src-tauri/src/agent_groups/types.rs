use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_ROOM_NAME_CHARS: usize = 120;
pub const MAX_ROOM_DESCRIPTION_CHARS: usize = 600;
pub const MAX_GROUP_MESSAGE_CHARS: usize = 32_000;
pub const MAX_GROUP_TURN_DEPTH: u32 = 3;
pub const DEFAULT_REPLY_MODE: &str = "mentions";

pub fn default_reply_mode() -> String {
    DEFAULT_REPLY_MODE.to_string()
}

pub fn normalize_reply_mode(raw: Option<&str>) -> Option<String> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Some(default_reply_mode()),
        Some(value) => match value.to_ascii_lowercase().as_str() {
            "mentions" => Some("mentions".to_string()),
            "all" => Some("all".to_string()),
            "lead" => Some("lead".to_string()),
            _ => None,
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupRoom {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub member_agent_ids: Vec<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default = "default_reply_mode")]
    pub reply_mode: String,
    #[serde(default)]
    pub stopped_through_unix_ms: Option<i64>,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupMessage {
    pub id: String,
    pub group_id: String,
    pub sender_kind: String,
    pub sender_id: String,
    pub sender_name: String,
    pub body: String,
    #[serde(default)]
    pub mentioned_agent_ids: Vec<String>,
    #[serde(default)]
    pub audience: Vec<String>,
    #[serde(default)]
    pub turn_depth: u32,
    pub created_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupPostResult {
    pub message: AgentGroupMessage,
    pub routed_agent_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGroupRoutingReceipt {
    pub id: String,
    pub group_id: String,
    pub message_id: String,
    pub sender_kind: String,
    pub sender_id: String,
    pub turn_depth: u32,
    pub mentioned_agent_ids: Vec<String>,
    pub routed_agent_ids: Vec<String>,
    pub halted_by_loop_guard: bool,
    #[serde(default)]
    pub halted_by_stop: bool,
    pub created_at_unix_ms: i64,
}

pub(crate) fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub(crate) fn dedupe_preserving_order(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        let trimmed = id.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            out.push(trimmed);
        }
    }
    out
}

pub fn is_halted_by_cascade_stop(
    room: &AgentGroupRoom,
    turn_depth: u32,
    origin_unix_ms: i64,
) -> bool {
    turn_depth > 0
        && room
            .stopped_through_unix_ms
            .is_some_and(|stop_ts| origin_unix_ms <= stop_ts)
}
