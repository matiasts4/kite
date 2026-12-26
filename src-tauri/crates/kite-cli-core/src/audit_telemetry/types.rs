//! Strongly-typed event and report data structures for `kite audit`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactionAuditEvent {
    pub event_id: String,
    pub thread_id: String,
    pub provider: String,
    pub model: Option<String>,
    /// `manual | auto | idle`
    pub trigger: String,
    /// `native | kite_ctx | native_fallback_kite_ctx`
    pub engine: String,
    /// `compacted | skipped | failed`
    pub outcome: String,
    pub tokens_before: Option<u64>,
    pub tokens_after: Option<u64>,
    pub tokens_freed: Option<u64>,
    pub reduction_pct: Option<f64>,
    /// `wire | checkpoint_scan | billing_output | deterministic | claude_report | unknown`
    pub post_token_source: String,
    pub duration_ms: u64,
    pub masked_tool_outputs: u64,
    pub dropped_reasoning_blocks: u64,
    pub error_reason: Option<String>,
    pub created_at_ms: i64,
}

impl CompactionAuditEvent {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        event_id: impl Into<String>,
        thread_id: impl Into<String>,
        provider: impl Into<String>,
        model: Option<String>,
        trigger: impl Into<String>,
        engine: impl Into<String>,
        outcome: impl Into<String>,
        tokens_before: Option<u64>,
        tokens_after: Option<u64>,
        post_token_source: impl Into<String>,
        duration_ms: u64,
        masked_tool_outputs: u64,
        dropped_reasoning_blocks: u64,
        error_reason: Option<String>,
        created_at_ms: i64,
    ) -> Self {
        let (tokens_freed, reduction_pct) = match (tokens_before, tokens_after) {
            (Some(b), Some(a)) if b > 0 => {
                let freed = b.saturating_sub(a);
                let pct = ((freed as f64 / b as f64) * 1000.0).round() / 10.0;
                (Some(freed), Some(pct))
            }
            _ => (None, None),
        };
        Self {
            event_id: event_id.into(),
            thread_id: thread_id.into(),
            provider: provider.into(),
            model,
            trigger: trigger.into(),
            engine: engine.into(),
            outcome: outcome.into(),
            tokens_before,
            tokens_after,
            tokens_freed,
            reduction_pct,
            post_token_source: post_token_source.into(),
            duration_ms,
            masked_tool_outputs,
            dropped_reasoning_blocks,
            error_reason,
            created_at_ms,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceAuditEvent {
    pub event_id: String,
    /// `kite_space | native_git`
    pub backend: String,
    /// `begin | land | abort | sync_peer | check_overlap | inspect_peer | pool_warm`
    pub operation: String,
    /// `solo | subagent | swarm | campaign | routine | mandate | unknown`
    pub origin: String,
    pub tx_id: Option<String>,
    pub repo_key: Option<String>,
    pub duration_ms: u64,
    pub reused_warm_slot: Option<bool>,
    pub strategy: Option<String>,
    /// `ok | conflict | dirty_preserved | noop | error`
    pub outcome: String,
    pub files_changed: u64,
    pub dirty_files: u64,
    pub path_overlaps: u64,
    pub contract_overlaps: u64,
    pub symbol_conflicts: u64,
    pub public_deltas: u64,
    pub slot_recycled: Option<bool>,
    pub error_code: Option<String>,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditStatusSnapshot {
    pub enabled: bool,
    pub env_override: Option<bool>,
    pub updated_at_ms: i64,
    pub config_path: String,
    pub db_path: String,
    pub db_exists: bool,
    pub db_bytes: u64,
    pub compaction_events: u64,
    pub space_events: u64,
    pub oldest_event_ms: Option<i64>,
    pub newest_event_ms: Option<i64>,
}
