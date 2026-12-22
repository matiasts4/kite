use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentStepPreview {
    pub id: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default)]
    pub streaming: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentChangedFile {
    pub path: String,
    #[serde(default)]
    pub additions: usize,
    #[serde(default)]
    pub deletions: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentChangedFilesSummary {
    pub files_count: usize,
    pub added_lines: usize,
    pub removed_lines: usize,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<SubagentChangedFile>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentRunUsage {
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
    #[serde(default)]
    pub cost_usd: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentRun {
    pub subagent_id: String,
    pub parent_thread_id: String,
    pub parent_tool_call_id: String,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swarm_member_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_uri: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_host_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest_activity: Option<String>,
    #[serde(default)]
    pub step_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_steps: Vec<SubagentStepPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_files_summary: Option<SubagentChangedFilesSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<SubagentRunUsage>,
    #[serde(default)]
    pub items: Vec<Value>,
    pub started_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmMember {
    pub name: String,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_role: Option<String>, // "worker" | "narrator" | "monitor"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_mode: Option<String>,
    pub state: String, // "waiting" | "working" | "stopped" | "killed"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_activity: Option<String>,
    #[serde(default)]
    pub channels: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<String>,
    #[serde(default)]
    pub last_read_seq: u64,
    #[serde(default)]
    pub pending_wake: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_active_unix_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_kind: Option<String>, // "error" | "quota"
    #[serde(default)]
    pub last_posted_seq: u64,
    #[serde(default)]
    pub auto_failover_count: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_source: Option<String>, // "builtin" | "custom_file" | "agent_profile" | "unmatched" | "none"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack_archetype: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub daemon_tier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawned_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmBoardPost {
    pub seq: u64,
    pub author: String,
    pub channel: String,
    pub text: String,
    #[serde(default)]
    pub mentions: Vec<String>,
    pub created_at_unix_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmChannel {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmSystemAttentionItem {
    pub id: String,
    pub kind: String, // "error" | "quota" | "stuck"
    pub member: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_thread_id: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmState {
    pub swarm_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coordinator_model: Option<String>,
    #[serde(default)]
    pub members: Vec<SwarmMember>,
    #[serde(default)]
    pub posts: Vec<SwarmBoardPost>,
    #[serde(default)]
    pub channels: Vec<SwarmChannel>,
    #[serde(default)]
    pub last_coordinator_wake_seq: u64,
    #[serde(default)]
    pub human_last_read_seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_json: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_html: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_updated_at_unix_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_error: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub system_attention: Vec<SwarmSystemAttentionItem>,
}

pub fn is_safe_swarm_id(id: &str) -> bool {
    let trimmed = id.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 128
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn sanitize_swarm_id(raw: &str, fallback_thread_id: &str) -> String {
    let trimmed = raw.trim();
    if is_safe_swarm_id(trimmed) {
        return trimmed.to_string();
    }
    let safe_fallback: String = fallback_thread_id
        .bytes()
        .filter(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
        .take(110)
        .map(char::from)
        .collect();
    if safe_fallback.is_empty() {
        "swarm_default".to_string()
    } else {
        format!("swarm_{safe_fallback}")
    }
}

impl SwarmState {
    pub fn empty_for(thread_id: &str, coordinator_model: Option<String>) -> Self {
        Self {
            swarm_id: sanitize_swarm_id(&format!("swarm_{thread_id}"), thread_id),
            title: "Swarm".to_string(),
            engine: None,
            coordinator_model,
            members: Vec::new(),
            posts: Vec::new(),
            channels: vec![SwarmChannel {
                name: "main".to_string(),
                topic: None,
                archived: false,
            }],
            last_coordinator_wake_seq: 0,
            human_last_read_seq: 0,
            view_json: None,
            view_html: None,
            view_updated_at_unix_ms: None,
            view_error: None,
            system_attention: Vec::new(),
        }
    }
}


#[derive(Debug, Clone)]
pub struct ChildSubagentSpawnParams {
    pub parent_thread_id: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub role: Option<String>,
    pub title: Option<String>,
    pub agent_id: Option<String>,
    pub mode: Option<String>,
    pub workspace_mode: String,
    pub fallback_cwd: Option<String>,
    pub task: String,
}

#[derive(Debug, Clone)]
pub struct ChildSubagentSpawnResult {
    pub child_thread_id: String,
    pub provider: String,
    pub model: Option<String>,
    pub working_directory: Option<String>,
}

